import axios, { AxiosError } from 'axios';
import { DEFAULT_BASE_URL } from './client.js';
import { CertenError } from './errors.js';
import { bytesToHex, utf8 } from './bytes.js';
import { sentWrite, stateAfterFailure } from './send-state.js';
import type { SignupChallenge, RedeemedRegistration } from './types.js';

/**
 * Provisioning an organization by proving you hold a key — no browser, no email, nobody at CERTEN.
 *
 * CERTEN is non-custodial: we never hold a customer's keys. A signup that required a human — ours
 * in an approvals queue, theirs in a browser, or an existing customer handing over a registration
 * token — contradicted that, and made CERTEN a friction point in the one flow where it should be
 * invisible.
 *
 * The anchor is an Ed25519 keypair, which is free to create, impossible for us to hold, needs no
 * inbox, and is a credential the caller needs anyway: every CERTEN identity is an Ed25519 key. One
 * step does two jobs.
 *
 * Standalone rather than client methods, for the reason that recurs across this SDK: the caller
 * holds no credential, and obtaining the first one is the entire purpose.
 */

interface Endpoint {
  /** Defaults to the SDK's configured gateway. */
  baseUrl?: string;
  timeoutMs?: number;
}

function fail(err: unknown, fallbackCode: string, path: string): never {
  const e = err as AxiosError<{ error?: string; code?: string }>;
  const status = e.response?.status ?? 0;
  const payload = e.response?.data;
  throw new CertenError(
    `certen: ${payload?.error ?? e.message}`,
    status,
    payload?.code ?? (status ? fallbackCode : 'NETWORK_ERROR'),
    { body: payload, ...(stateAfterFailure('POST', path, status, e.code, payload?.code) === 'may_have_left' ? { outcomeUnknown: true, sent: [sentWrite('POST', path)] } : {}) },
  );
}

/**
 * Ask for a nonce to sign.
 *
 * Pass `publicKey` — it binds the challenge to your key, so nobody who observes the nonce in flight
 * can answer it with their own.
 */
export async function requestSignupChallenge(
  publicKey?: string,
  options: Endpoint = {},
): Promise<SignupChallenge> {
  const base = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
  try {
    const { data } = await axios.post(
      `${base}/v1/signup/challenge`,
      publicKey ? { public_key: publicKey } : {},
      { timeout: options.timeoutMs ?? 30_000, headers: { 'Content-Type': 'application/json' } },
    );
    return data as SignupChallenge;
  } catch (err) {
    return fail(err, 'SIGNUP_CHALLENGE_FAILED', '/v1/signup/challenge');
  }
}

/**
 * Answer a challenge and receive a new organization with its first API key.
 *
 * `signature` is a DETACHED Ed25519 signature over the UTF-8 bytes of `signupMessage(publicKey, nonce)`.
 *
 * **The API key is returned once.** The nonce is spent by this call whether or not it succeeded, so
 * a retry needs a fresh challenge.
 */
export async function completeSignup(
  params: { publicKey: string; nonce: string; signature: string; orgName?: string },
  options: Endpoint = {},
): Promise<RedeemedRegistration> {
  const base = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
  try {
    const { data } = await axios.post(
      `${base}/v1/signup`,
      {
        public_key: params.publicKey,
        nonce: params.nonce,
        signature: params.signature,
        ...(params.orgName ? { org_name: params.orgName } : {}),
      },
      { timeout: options.timeoutMs ?? 30_000, headers: { 'Content-Type': 'application/json' } },
    );
    return data as RedeemedRegistration;
  } catch (err) {
    return fail(err, 'SIGNUP_FAILED', '/v1/signup');
  }
}

/**
 * The text whose signature opens an account: it says what it is for, and is longer than the 32 bytes of any hash that Accumulate has signed.
 */
export function signupMessage(publicKey: string, nonce: string): string {
  const [key, n] = [publicKey, nonce].map((x) => String(x).trim().toLowerCase().replace(/^0x/, ''));
  if (!/^[0-9a-f]{64}$/.test(key!) || !/^[0-9a-f]{64}$/.test(n!)) throw new CertenError('certen: the public key and the nonce are 32 bytes each, as hex', 0, 'SIGNUP_CHALLENGE_INVALID');
  return `CERTEN: open an account\npublic key: ${key}\nnonce: ${n}\n`;
}

/**
 * Both steps, for a caller that can sign.
 *
 * ```ts
 * const { org, api_key } = await selfSignup({
 *   publicKey: myPublicKeyHex,
 *   sign: (messageHex) => signWithMyKey(messageHex),   // detached ed25519 over the BYTES of the text
 *   orgName: 'my-agent',
 * });
 * ```
 *
 * `sign` receives the text of `signupMessage` as the hex of its bytes and must return the signature as hex.
 * The text is made here and only compared with the gateway's: the bare nonce is never signed, for a gateway
 * could send the hash of a transaction as one. That signature is made
 * with a private key this SDK never sees — which is the point, and why signing is a callback rather
 * than a key parameter.
 */
export async function selfSignup(
  params: {
    publicKey: string;
    sign: (messageHex: string) => string | Promise<string>;
    orgName?: string;
  },
  options: Endpoint = {},
): Promise<RedeemedRegistration> {
  const challenge = await requestSignupChallenge(params.publicKey, options);
  const message = signupMessage(params.publicKey, challenge.nonce);
  if (challenge.message === undefined) {
    throw new CertenError('certen: this gateway asks for a signature on a bare number, which could be the hash of a transaction. Nothing was signed. It has to be updated first.', 0, 'SIGNUP_GATEWAY_TOO_OLD');
  }
  if (challenge.message !== message) {
    throw new CertenError('certen: the gateway asks for a signature on another text than the one that opens an account. Nothing was signed.', 0, 'SIGNUP_MESSAGE_MISMATCH', { details: { asked: challenge.message } });
  }
  const signature = await params.sign(bytesToHex(utf8(message)));
  return completeSignup(
    {
      publicKey: params.publicKey,
      nonce: challenge.nonce,
      signature,
      orgName: params.orgName,
    },
    options,
  );
}
