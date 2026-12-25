import axios, { AxiosInstance, AxiosError, AxiosRequestConfig } from 'axios';
import { randomHex } from './random.js';
import { DEFAULT_BASE_URL } from './defaults.js';
import { SDK_VERSION } from './version.js';
import { CertenError, CertenForeignOriginError, canSucceedLater } from './errors.js';
import { retrySafetyOf, type RetrySafety } from './retry-safety.js';
import { VENDORED_ERROR_CODES } from './error-codes.js';
import { changesNothingFurther, leftWith, sentWrite, stateAfterFailure, writeLeft } from './send-state.js';
import { assertOwnOrigin, redirectStaysOnOrigin } from './origin.js';
import { IdentityResource } from './resources/identity.js';
import { TransactionResource } from './resources/transaction.js';
import { GovernanceResource } from './resources/governance.js';
import { PendingResource } from './resources/pending.js';
import { SignResource } from './resources/sign.js';
import { PortfolioResource } from './resources/portfolio.js';
import { KernelAccountsResource } from './resources/kernel-accounts.js';
import { BillingResource } from './resources/billing.js';
import { AdminResource } from './resources/admin.js';
import { ExecuteResource } from './resources/execute.js';
import { ChainsResource } from './resources/chains.js';
import { TransparencyResource } from './resources/transparency.js';
import { HealthResource } from './resources/health.js';
import { WebhooksResource } from './resources/webhooks.js';
import { ProofResource } from './resources/proof.js';
import { DeviceResource } from './resources/device.js';
import { OAuthClientsResource } from './resources/oauth-clients.js';
import { RegistrationTokensResource } from './resources/registration-tokens.js';
import { fetchOAuthToken } from './oauth.js';
import { runDoctor, type DoctorReport } from './doctor.js';
import { runReadiness, type Readiness, type ReadinessParams } from './readiness.js';
import type { CertenClientOptions,
  MeResponse,
  OAuthTokens,
} from './types.js';

/**
 * The gateway this SDK talks to when the caller does not say.
 *
 * It must be a host that actually serves the API. This default was `https://api.certen.io`, which resolves
 * — to the Certen marketing site. So a client constructed without `baseUrl` returned HTML for every call,
 * and the failure read as a broken SDK rather than a wrong address. Point it only at a host whose
 * `/v1/health` answers.
 *
 * Precedence: `options.baseUrl` → `CERTEN_API_URL` → this. The env var exists so a deployment can be
 * retargeted (staging, a self-hosted gateway, a future `api.certen.io` once it fronts the gateway) without
 * a code change or an SDK release.
 */
export { DEFAULT_BASE_URL };

/** Read an env var without assuming `process` exists — this SDK also runs in browsers, where touching a
 *  bare `process` is a ReferenceError rather than `undefined`. */
function envBaseUrl(): string | undefined {
  try {
    return typeof process !== 'undefined' ? process.env?.CERTEN_API_URL || undefined : undefined;
  } catch {
    return undefined;
  }
}
/** Node, as opposed to a browser or a worker. Reads nothing that throws when `process` is absent. */
function isNode(): boolean {
  return typeof process !== 'undefined' && typeof process.versions === 'object' && !!process.versions?.node;
}
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_BASE_BACKOFF_MS = 250;
const DEFAULT_MAX_BACKOFF_MS = 8_000;
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * The code to report when the gateway returns an error with no machine-readable `code`.
 *
 * Not hypothetical: an edge-level 502 from Cloudflare has a `text/plain` body, so `data.code` is
 * undefined and every such failure surfaced as `UNKNOWN_ERROR` — a code that appears nowhere in the
 * documented catalog. Callers branching on `BAD_GATEWAY`, exactly as `docs/errors.md` tells them to,
 * silently never matched. Mapping by status keeps the SDK's codes inside the documented set no
 * matter which layer produced the error.
 *
 * A `code` sent by the gateway always wins over this table.
 */
const CODE_BY_STATUS: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  429: 'RATE_LIMIT_EXCEEDED',
  500: 'INTERNAL_ERROR',
  // 503/504 are also "a downstream service did not answer", which is what BAD_GATEWAY documents.
  502: 'BAD_GATEWAY',
  503: 'BAD_GATEWAY',
  504: 'BAD_GATEWAY',
};

interface RetryConfig extends AxiosRequestConfig {
  __retryCount?: number;
  /** An earlier send of this write may have been done, and nothing said so. */
  __outcomeUnknown?: boolean;
  /** Set once the request has been resent after a reset on a reused keep-alive connection, so it is resent at most once for that cause. */
  __staleSocketResent?: boolean;
}

const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE']);

/**
 * True when the request was written to a pooled keep-alive connection and the reset came before any response.
 *
 * A server (or the proxy before it) closes a connection it has held idle past its own timeout. When this process's event loop is busy for longer
 * than that (a proof checked here, a loaded machine), the close is only noticed after the next request has been written to the dead socket, which
 * the server answers with a reset. Node documents this case for `request.reusedSocket`. It does NOT prove the request never reached the server's
 * application: a server that read the request and then dropped the connection looks the same (EWA-F126). So only an idempotent request is resent
 * outside `maxRetries`. The Node request sits behind follow-redirects' wrapper when redirects are handled.
 */
function resetOnReusedSocket(error: AxiosError): boolean {
  if (error.response || error.code !== 'ECONNRESET') return false;
  const req = error.request as { reusedSocket?: unknown; _currentRequest?: { reusedSocket?: unknown } } | undefined;
  return req?.reusedSocket === true || req?._currentRequest?.reusedSocket === true;
}

/** Whether repeating this request changes nothing further: an idempotent method. */
function idempotentMethod(cfg: AxiosRequestConfig): boolean {
  return IDEMPOTENT_METHODS.has((cfg.method ?? 'GET').toUpperCase());
}

/** The Idempotency-Key this request carries, or undefined. */
function keyOf(cfg: AxiosRequestConfig): string | undefined {
  const headers = (cfg.headers ?? {}) as Record<string, unknown> & { get?: (name: string) => unknown };
  const key = typeof headers.get === 'function' ? headers.get('Idempotency-Key') : headers['Idempotency-Key'] ?? headers['idempotency-key'];
  return typeof key === 'string' && key.length > 0 ? key : undefined;
}

/**
 * Whether this client sends a failed request again by itself.
 *
 * A request that changes nothing the second time: when it can succeed later. A write: when the gateway refused it before doing anything (429) or no
 * connection was made; otherwise only with an Idempotency-Key on a route where the gateway says that a second one does no harm, and then only for a
 * failure the gateway itself calls retryable, or for a lost connection. Never after an answer nobody can read, or none in time: such a write may have
 * been done, and a failed one is not remembered by its key, so the same key would do it again. Whether the caller may repeat it is another question,
 * and `send-state.ts` answers it: this one is about the same bytes with the same key, straight away.
 */
function repeats(cfg: AxiosRequestConfig, harmless: boolean, safety: RetrySafety | undefined, f: { status: number; code: string; open: boolean; stated: boolean; transport?: string }): boolean {
  if (!canSucceedLater(f.status, f.code)) return false;
  if (harmless || f.status === 429 || (f.status === 0 && !f.open)) return true;
  if (!safety || !keyOf(cfg)) return false;
  if (f.open && !f.stated) return f.status === 0 && LOST_CONNECTION.has(f.transport ?? '');
  // The answer to a key is kept, refusals too: only the one that says "still running" changes under it.
  return f.status !== 409 || safety !== 'idempotent-with-key' || f.code === 'IDEMPOTENCY_KEY_IN_FLIGHT';
}
const LOST_CONNECTION = new Set(['ECONNRESET', 'EPIPE', 'ERR_SOCKET_CLOSED']);

interface RateLimitState {
  // Last-seen rate-limit reset, in ms-since-epoch. When the SDK gets a 429
  // it remembers this so subsequent requests can pre-emptively wait.
  resetAt: number | null;
}

export class CertenClient {
  private http: AxiosInstance;
  private rateLimit: RateLimitState = { resetAt: null };
  private maxRetries: number;
  private baseBackoffMs: number;
  private maxBackoffMs: number;

  public identity: IdentityResource;
  public transaction: TransactionResource;
  public governance: GovernanceResource;
  public pending: PendingResource;
  public sign: SignResource;
  public portfolio: PortfolioResource;
  /** The kernel accounts this organization pays for. */
  public kernelAccounts: KernelAccountsResource;
  public admin: AdminResource;
  /** Balance, commitments, and adding funds. See resources/billing.ts. */
  public billing: BillingResource;
  /** The proof-gated execution flow as one call: open, sign, submit, poll, prove. See resources/execute.ts. */
  public execute: ExecuteResource;
  /** The public contract registry — which chains CERTEN is on, and where. Needs no API key. */
  public chains: ChainsResource;
  /**
   * The public transparency log — signed tree heads, consistency proofs, published price books.
   * What makes a receipt checkable rather than merely signed. Needs no API key.
   */
  public transparency: TransparencyResource;
  /**
   * Whether CERTEN can serve right now, and what is wrong when it cannot. Needs no API key —
   * a caller whose credential is rejected can still learn whether the platform is the problem.
   */
  public health: HealthResource;
  /**
   * Webhook endpoints and their delivery history. The gateway has pushed events all along; nothing
   * on this side could register an endpoint or see why a delivery failed.
   */
  public webhooks: WebhooksResource;
  /** Reading and sharing proofs. See resources/proof.ts. */
  public proof: ProofResource;
  /** Device authorization, so a terminal can obtain its own key. Needs no API key. */
  public device: DeviceResource;
  /**
   * The OAuth2 clients your organization owns. Tokens could be obtained and revoked from code all
   * along; the client that issues them could only be created by hand in the portal.
   */
  public oauthClients: OAuthClientsResource;
  /**
   * Registration tokens — letting a new organization be created without a browser. Minting needs
   * `org:invite`; redeeming needs nothing, and is the standalone `redeemRegistrationToken`.
   */
  public registrationTokens: RegistrationTokensResource;

  /**
   * Diagnose this setup and say what is blocking it.
   *
   * Never throws for a failed check — a diagnosis that cannot report a broken setup is useless.
   * `report.ok` is false when something failed; warnings do not clear it and do not set it.
   * See doctor.ts for what each check exists to catch.
   */
  /**
   * Who this credential is, and what it may do.
   *
   * One call, and the only way to learn your own organization and scopes. It accepted a portal
   * session only until the gateway's 2026-08 change, so a machine holding an API key could not ask
   * — clients resorted to probing endpoints and reading the 403s to guess what they were allowed
   * to do.
   *
   * Check `scopes` before a flow rather than after: a missing scope surfaces otherwise as a 403
   * partway through, when some of the work may already have happened.
   */
  me(): Promise<MeResponse> {
    return this.http.get('/v1/me').then((r) => r.data as MeResponse);
  }

  /**
   * How this client authenticates. Set once at construction.
   *
   * Not readonly-by-type only for the minted token, which is replaced as it is refreshed.
   */
  private auth:
    | { kind: 'apiKey'; apiKey: string }
    | { kind: 'token'; accessToken: string }
    | { kind: 'clientCredentials'; clientId: string; clientSecret: string; scope?: string };

  /** The current minted token and when it stops being usable. */
  private minted?: { accessToken: string; expiresAt: number };

  /** In-flight mint, so N concurrent requests cause ONE token request rather than N. */
  private minting?: Promise<string>;

  /**
   * A usable bearer token, minting or re-minting as needed.
   *
   * Re-mints 60 seconds BEFORE expiry rather than on the 401 that expiry would otherwise cause.
   * Waiting for the rejection means at least one request fails for a reason the caller can do
   * nothing about, and on a long-running agent that is a failure every hour, forever.
   *
   * The single-flight guard matters more than it looks: a process that fires ten concurrent calls
   * on a cold client would otherwise mint ten tokens, and every one but the last is immediately
   * abandoned — an invisible leak of live credentials.
   */
  private async bearerToken(): Promise<string> {
    // Narrowed on a LOCAL. `this.auth` is a property, so TypeScript discards a narrowing of it
    // across the awaits below and the union widens back to include the api-key branch.
    const auth = this.auth;
    if (auth.kind === 'apiKey') throw new CertenError('certen: not a bearer credential', 0, 'NO_CREDENTIAL');
    if (auth.kind === 'token') return auth.accessToken;

    const REFRESH_MARGIN_MS = 60_000;
    if (this.minted && this.minted.expiresAt - REFRESH_MARGIN_MS > Date.now()) {
      return this.minted.accessToken;
    }
    if (this.minting) return this.minting;

    this.minting = fetchOAuthToken(
      { clientId: auth.clientId, clientSecret: auth.clientSecret, scope: auth.scope },
      { baseUrl: this.http.defaults.baseURL ?? undefined },
    ).then((tokens: OAuthTokens) => {
      // A gateway that omits `expires_in` is treated as one hour — the documented lifetime — rather
      // than as "never expires", which would strand this client on a dead token indefinitely.
      const ttlMs = (tokens.expires_in ?? 3600) * 1000;
      this.minted = { accessToken: tokens.access_token, expiresAt: Date.now() + ttlMs };
      return tokens.access_token;
    }).finally(() => {
      this.minting = undefined;
    });

    return this.minting;
  }

  doctor(options: { includeRegistry?: boolean } = {}): Promise<DoctorReport> {
    return runDoctor(this, options);
  }

  /**
   * Is this identity, on this chain, able to act right now - and if not, what is the first thing in the way?
   *
   * Where `doctor()` answers organization-wide questions, this answers the one asked just before sending: the gateway, the credential, the
   * identity, the chain, the key page (read from Accumulate as well as from the gateway), the key page's credits, the organization's
   * balance, and the gas on the abstract account against the amount about to move. Ordered by dependency; `ready` only when every
   * check is `ok` or `warn`. An answer that could not be had is `unknown`, never `ok`.
   *
   * Never throws for a failed check. See readiness.ts.
   */
  readiness(params: ReadinessParams): Promise<Readiness> {
    return runReadiness(this, params);
  }

  constructor(options: CertenClientOptions & {
    maxRetries?: number;
    baseBackoffMs?: number;
    maxBackoffMs?: number;
    /** When true (default), the SDK auto-generates an Idempotency-Key for
     *  every POST so a retried network error is safe to replay. Set false
     *  to opt out and supply your own key in request options. */
    autoIdempotencyKey?: boolean;
    /**
     * Round-2 #42: opt out of auto-idempotency for specific routes (e.g.
     * `'/v1/oauth/token'`, where the operation is naturally idempotent on
     * the server side and the SDK-generated key would just waste DB rows).
     *
     * Each entry can be:
     *  - a literal path string (exact match against `req.url`),
     *  - a path prefix ending with `*` (`'/v1/admin/usage*'`),
     *  - or a RegExp.
     */
    skipIdempotencyFor?: Array<string | RegExp>;
  }) {
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.baseBackoffMs = options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
    this.maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;

    // Exactly one credential, checked here rather than at the first 401. A client constructed with
    // none of them used to send `X-API-Key: undefined` and fail on whatever call happened to run
    // first, which points the blame at that call instead of at the construction.
    const credentials = [options.apiKey, options.accessToken, options.clientId].filter(Boolean);
    if (credentials.length === 0) {
      throw new CertenError(
        'certen: no credential. Pass `apiKey`, or `clientId` and `clientSecret` for an unattended '
        + 'process, or an `accessToken` you already hold.',
        0, 'NO_CREDENTIAL',
      );
    }
    if (options.clientId && !options.clientSecret) {
      throw new CertenError(
        'certen: `clientId` was given without `clientSecret`. Both are needed to mint a token.',
        0, 'INCOMPLETE_CLIENT_CREDENTIALS',
      );
    }

    this.auth = options.apiKey
      ? { kind: 'apiKey', apiKey: options.apiKey }
      : options.accessToken
        ? { kind: 'token', accessToken: options.accessToken }
        : {
          kind: 'clientCredentials',
          clientId: options.clientId as string,
          clientSecret: options.clientSecret as string,
          scope: options.scope,
        };

    const baseURL = options.baseUrl ?? envBaseUrl() ?? DEFAULT_BASE_URL;
    this.http = axios.create({
      baseURL,
      headers: {
        // The credential header is set per-request by the interceptor below, because a minted token
        // changes over the client's life and a header baked in here never would.
        'Content-Type': 'application/json',
        // A browser forbids scripts setting User-Agent (the request would be refused or the header silently dropped), so only a Node
        // process names itself. It names the SDK's own version, not whatever package happens to be running it.
        ...(isNode() ? { 'User-Agent': `certen-sdk-node/${SDK_VERSION}` } : {}),
      },
      timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      validateStatus: (status) => status >= 200 && status < 300,
      // The key travels on every request, so a redirect off the gateway's own origin must not carry it. Refused by name, not
      // followed without the key: a gateway that redirects elsewhere is misconfigured or compromised, and either way the caller
      // should hear it. (An http -> https upgrade of the same host is allowed.) Node's http adapter only; browsers follow redirects
      // themselves.
      beforeRedirect: (redirect: Record<string, unknown>) => {
        const to = String(redirect.href ?? `${String(redirect.protocol)}//${String(redirect.host ?? redirect.hostname)}${String(redirect.path ?? '')}`);
        if (!redirectStaysOnOrigin(baseURL, to)) {
          throw new CertenForeignOriginError(
            `certen: the gateway redirected to ${JSON.stringify(to)}, which is not its own origin. The redirect was not followed and no credential was sent there.`,
            to, baseURL, 'redirect',
          );
        }
      },
    });

    const autoIdem = options.autoIdempotencyKey !== false;
    const skipPatterns = options.skipIdempotencyFor ?? [];
    const shouldSkip = (path: string): boolean => {
      for (const p of skipPatterns) {
        if (typeof p === 'string') {
          if (p.endsWith('*') ? path.startsWith(p.slice(0, -1)) : path === p) return true;
        } else if (p instanceof RegExp && p.test(path)) {
          return true;
        }
      }
      return false;
    };

    // Auto-stamp Idempotency-Key on every POST that didn't already supply one.
    this.http.interceptors.request.use(async (req) => {
      // First, before the credential is attached or anything is sent: the key goes only to this client's own origin.
      assertOwnOrigin(req.url, req.baseURL ?? baseURL, 'request');
      const reqPath = req.url ?? '';

      // Attach the credential here, not at construction: a minted token is refreshed over this
      // client's life, and a header fixed in the axios defaults could never change.
      const headers = (req.headers ?? {}) as Record<string, string>;
      if (this.auth.kind === 'apiKey') {
        headers['X-API-Key'] = this.auth.apiKey;
      } else {
        headers.Authorization = `Bearer ${await this.bearerToken()}`;
      }
      req.headers = req.headers ?? headers;
      // No body, no content type. The gateway reads `Content-Type: application/json` with an empty body as malformed JSON and answers 400 before the route runs, which made
      // every body-less POST (the gas drip) fail whatever the gateway was configured to do. The header is cleared rather than deleted: axios would add its own form content
      // type to a POST that has none, and the gateway refuses that too.
      if (req.data === undefined || req.data === null) (req.headers as unknown as { setContentType?: (v: null) => unknown }).setContentType?.(null);
      if (autoIdem && (req.method ?? 'GET').toUpperCase() === 'POST' && !shouldSkip(reqPath)) {
        const headers = req.headers ?? {};
        if (!('Idempotency-Key' in headers) && !('idempotency-key' in headers)) {
          (headers as Record<string, string>)['Idempotency-Key'] = generateIdempotencyKey();
          req.headers = headers;
        }
      }
      // Respect a rate-limit window the gateway already told us about — but BOUNDED.
      //
      // This slept for the entire remaining window with no ceiling, so a 429 carrying
      // `Retry-After: 3600` parked the next request for an hour inside the HTTP client, ignoring
      // both `maxBackoffMs` and the per-request timeout, with no way for the caller to escape it.
      // Capping at `maxBackoffMs` keeps the wait to something the caller agreed to; if the window
      // has genuinely not reopened the next attempt returns 429 and the retry path handles it.
      if (this.rateLimit.resetAt && Date.now() < this.rateLimit.resetAt) {
        const wait = Math.min(this.rateLimit.resetAt - Date.now(), this.maxBackoffMs);
        await sleep(wait);
        this.rateLimit.resetAt = null;
      }
      return req;
    });

    // Wrap errors into the typed taxonomy + retry transient failures.
    this.http.interceptors.response.use(
      (response) => {
        // Self-throttle ONLY once the window is actually exhausted.
        //
        // Two things were wrong here. `x-ratelimit-reset` is SECONDS REMAINING, not a Unix
        // timestamp — the gateway sends `56` with a 60-second window — so `Number(reset) * 1000`
        // produced 56000, an instant in 1970, and the guard above never fired. The throttle has
        // never run.
        //
        // Simply correcting the arithmetic would have been far worse than the bug: `reset` comes
        // back on EVERY response, so setting the window from it unconditionally would sleep the
        // full remaining window before every single request. It is only meaningful when
        // `x-ratelimit-remaining` has reached zero.
        const reset = response.headers['x-ratelimit-reset'];
        const remaining = response.headers['x-ratelimit-remaining'];
        if (remaining === '0' && typeof reset === 'string' && /^\d+$/.test(reset)) {
          this.rateLimit.resetAt = Date.now() + Number(reset) * 1000;
        }
        const left = leftWith(response.config.method ?? 'GET', response.config.url ?? '', response.data);
        if (left) writeLeft(left);
        return response;
      },
      async (error: AxiosError<{ error?: string; code?: string }> & { config?: RetryConfig }) => {
        // An error this client raised itself (the origin guard, a failed token mint) is already typed. It is not a transport
        // failure, and wrapping it as NETWORK_ERROR would make it retryable.
        if (error instanceof CertenError) throw error;
        // follow-redirects wraps what a beforeRedirect hook throws, one or two levels down.
        for (let cause: unknown = (error as { cause?: unknown }).cause, depth = 0; cause && depth < 5; depth++) {
          if (cause instanceof CertenForeignOriginError) throw cause;
          cause = (cause as { cause?: unknown }).cause;
        }
        const cfg = error.config;
        // A reset on a pooled connection the server had most likely closed for idleness: an IDEMPOTENT request is resent once on a new
        // connection. Repeating it changes nothing, so it does not count against `maxRetries`: with `maxRetries: 0` it used to surface as
        // NETWORK_ERROR whenever the event loop had been busy past the gateway's keep-alive timeout (EWA-F97: buildReceipt lost the registry,
        // and so the explorer link, after checking a proof on a loaded machine). A write is not resent here even with an Idempotency-Key: the
        // reset does not prove the gateway never read it, and a caller's `maxRetries` is its declared attempt policy (the CLI's spends make
        // one attempt). A keyed write is repeated only by the counted retry below (EWA-F126).
        if (cfg && !cfg.__staleSocketResent && resetOnReusedSocket(error) && idempotentMethod(cfg)) {
          cfg.__staleSocketResent = true;
          return this.http.request(cfg);
        }
        const status = error.response?.status ?? 0;
        // A non-JSON error body (an edge 502, an HTML error page) leaves `data` as a string, so
        // `data?.code` is undefined — fall back to the status map rather than to UNKNOWN_ERROR.
        // A request for bytes (`responseType: 'arraybuffer'`) gets its error body as bytes too: read them as the JSON they are, or the gateway's
        // code and an older gateway's unmatched route would be lost.
        const raw: unknown = error.response?.data;
        let body = error.response?.data as { error?: string; code?: string } | string | undefined;
        if (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) {
          const bytes = raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
          const text = new TextDecoder().decode(bytes);
          try { body = JSON.parse(text) as { error?: string; code?: string }; } catch { body = text; }
        }
        const sentCode = typeof body === 'object' && body !== null ? body.code : undefined;

        // "This gateway has no such endpoint" and "that thing does not exist" are both 404s, and
        // collapsing them produced the least useful message on the surface: `certen pricing`, a
        // command the CLI advertises in its own --help, answered `Error [NOT_FOUND]: Not Found`.
        // Nothing in that says whether the key lacks access, the resource is missing, or — the
        // actual cause — the deployed gateway is older than this client.
        //
        // The two are cleanly distinguishable. Fastify's unmatched-route 404 carries `statusCode`
        // and a `Route GET:/v1/x not found` message and NO `code`; every handler-raised 404 carries
        // a `code`. So an absent `code` plus that message shape means the route is not registered.
        //
        // This matters on every release: clients and gateway deploy separately, and the window
        // where one is ahead of the other is exactly when someone hits it.
        const skew = status === 404 && sentCode === undefined
          && typeof (body as { message?: unknown })?.message === 'string'
          && /^Route\s+\w+:/.test((body as { message: string }).message);

        const code = sentCode
          ?? (skew ? 'ENDPOINT_NOT_ON_GATEWAY'
            : status === 0 ? 'NETWORK_ERROR' : CODE_BY_STATUS[status] ?? 'UNKNOWN_ERROR');
        const sentMessage = typeof body === 'object' && body !== null ? body.error : undefined;
        const method = (error.config?.method ?? 'GET').toUpperCase();
        const path = error.config?.url ?? 'that endpoint';
        const message = skew
          ? `certen: this gateway does not serve ${method} ${path}. `
            + 'The deployed gateway is older than this client — upgrade the gateway, or pin an '
            + 'older client version.'
          : sentMessage ?? error.message;
        const requestId = (error.response?.headers?.['x-request-id'] as string | undefined) ?? undefined;
        const retryAfter = error.response?.headers?.['retry-after'];

        // `details` carries whatever is STRUCTURED about this failure, from either side.
        //
        // It used to hold only `retryAfter`, so the gateway's own `details` — the per-field
        // validation entries naming exactly what was wrong — reached callers only via `body`,
        // which is not where anyone looks. A tool rendering `error.details` therefore showed
        // nothing for the one error class where structure is most useful.
        //
        // `retryAfter` keeps its place: `CertenError.retryAfterSeconds` reads it from here.
        const serverDetails = (body as { details?: unknown } | undefined)?.details;
        const details = retryAfter || serverDetails !== undefined
          ? {
            ...(retryAfter ? { retryAfter: Number(retryAfter) } : {}),
            ...(serverDetails !== undefined ? { validation: serverDetails } : {}),
          }
          : undefined;

        if (status === 429 && typeof retryAfter === 'string') {
          this.rateLimit.resetAt = Date.now() + Number(retryAfter) * 1000;
        }

        // The parsed body travels with the error. A 402 carries a payment target,
        // and dropping the body reduced it to a message string the caller could
        // only regex. Only objects are passed on: a string body (HTML error page)
        // would give typed accessors something meaningless to read.
        const parsedBody = typeof body === 'object' && body !== null ? body : undefined;
        const safety = cfg ? retrySafetyOf(method, path) : undefined;
        const harmless = changesNothingFurther(method, path);
        const open = stateAfterFailure(method, path, status, error.code, sentCode) === 'may_have_left';
        if (cfg && open) cfg.__outcomeUnknown = true;
        // What a later send was told does not say what became of an earlier one. "Too many requests" and "no connection" do not, and neither does a
        // refusal: "this was signed already" may be what the first one did.
        const outcomeUnknown = open || cfg?.__outcomeUnknown === true;
        const sent = outcomeUnknown ? [sentWrite(method, path)] : undefined;
        const wrapped = CertenError.fromAxios(message, status, code, {
          requestId, details, body: parsedBody, outcomeUnknown, sent,
          ...(cfg && outcomeUnknown && safety === 'idempotent-with-key' ? { idempotencyKey: keyOf(cfg) } : {}),
        });

        // Retry transient failures with exponential backoff + jitter, where a repeat can do no harm (EWA-F126).
        if (cfg && repeats(cfg, harmless, safety, { status, code, open, stated: VENDORED_ERROR_CODES.includes(sentCode ?? ''), transport: error.code })) {
          cfg.__retryCount = (cfg.__retryCount ?? 0) + 1;
          if (cfg.__retryCount <= this.maxRetries) {
            // The server's own `Retry-After` wins over the local curve.
            //
            // Exponential backoff is a guess made without information; `Retry-After` is the
            // gateway stating when the window actually reopens. Ignoring it — as this did — meant
            // retrying early, which cannot succeed, and each failed attempt still counts against
            // the limit. Capped at `maxBackoffMs` so a large server value cannot park a caller
            // for longer than they agreed to wait, and jittered like the fallback so a fleet
            // released at the same instant does not stampede.
            const serverHint = retryAfter ? Number(retryAfter) * 1000 : NaN;
            const base = Number.isFinite(serverHint) && serverHint > 0
              ? Math.min(this.maxBackoffMs, serverHint)
              : Math.min(this.maxBackoffMs, this.baseBackoffMs * Math.pow(2, cfg.__retryCount - 1));
            const jitter = Math.floor(Math.random() * Math.min(base, 1_000));
            await sleep(base + jitter);
            return this.http.request(cfg);
          }
        }

        if (sent) writeLeft(sent[0]!);
        throw wrapped;
      },
    );

    this.identity = new IdentityResource(this.http, generateIdempotencyKey);
    this.transaction = new TransactionResource(this.http);
    this.governance = new GovernanceResource(this.http);
    this.pending = new PendingResource(this.http);
    this.sign = new SignResource(this.http);
    this.portfolio = new PortfolioResource(this.http);
    this.kernelAccounts = new KernelAccountsResource(this.http);
    this.admin = new AdminResource(this.http);
    this.billing = new BillingResource(this.http, this);
    this.execute = new ExecuteResource(this.http, generateIdempotencyKey);
    this.chains = new ChainsResource(this.http);
    this.transparency = new TransparencyResource(this.http);
    this.health = new HealthResource(this.http);
    this.webhooks = new WebhooksResource(this.http);
    this.proof = new ProofResource(this.http);
    this.device = new DeviceResource(this.http);
    this.oauthClients = new OAuthClientsResource(this.http);
    this.registrationTokens = new RegistrationTokensResource(this.http);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function generateIdempotencyKey(): string {
  // Stable across retries within a process; unique across calls.
  return `sdk_${Date.now().toString(36)}_${randomHex(8)}`;
}

/**
 * Async iterator helper for paginated list endpoints.
 *
 * **Prefer the `listAll()` method on the resource** — `certen.transaction.listAll()`,
 * `certen.pending.listAll()`. They call this internally and need no adapter.
 *
 * This takes a callback returning `{ items }`, and no SDK method returns that shape: `list()`
 * returns `{ transactions }`, `shares()` returns `{ shares }`. So using it directly meant writing
 * the adapter that should have shipped with it. Since 0.7.0 that adapter lives on the resources,
 * and this stays exported for list endpoints the SDK does not model yet, and for callers paginating
 * their own API.
 *
 * `paginateWithTotal` exposes `{ item, index, total }` for progress UIs that need to render
 * "27 of 412". When the server does not return `total`, the yielded object's `total` is undefined.
 */
export async function* paginate<T>(
  fetchPage: (limit: number, offset: number) => Promise<{ items: T[]; total?: number; hasMore?: boolean }>,
  pageSize = 100,
): AsyncIterableIterator<T> {
  let offset = 0;
  for (;;) {
    const { items, hasMore } = await fetchPage(pageSize, offset);
    for (const it of items) yield it;

    // `hasMore` when the endpoint reports it; a short page otherwise.
    //
    // The fallback is not equivalent, and the difference is the reason the gateway now sends the
    // field. A final page that lands EXACTLY on the page size is indistinguishable from a full one,
    // so short-page inference either stops a page early — reporting a partial ledger as complete,
    // which for a reconciliation is worse than an error — or spends an extra request discovering an
    // empty page. It stays only because the SDK is regularly pointed at an older gateway.
    if (hasMore !== undefined) {
      if (!hasMore) return;
    } else if (items.length < pageSize) {
      return;
    }

    // Guard against a server that reports more while returning nothing: without this the loop
    // never advances and never ends.
    if (items.length === 0) return;
    offset += items.length;
  }
}

export async function* paginateWithTotal<T>(
  fetchPage: (limit: number, offset: number) => Promise<{ items: T[]; total?: number }>,
  pageSize = 100,
): AsyncIterableIterator<{ item: T; index: number; total: number | undefined }> {
  let offset = 0;
  for (;;) {
    const { items, total } = await fetchPage(pageSize, offset);
    for (let i = 0; i < items.length; i++) {
      yield { item: items[i], index: offset + i, total };
    }
    if (items.length < pageSize) return;
    offset += items.length;
  }
}
