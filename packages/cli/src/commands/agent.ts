import { Command } from 'commander';
import { readFileSync, writeFileSync } from 'node:fs';
import { countEntrySigners, revocationOf, signEntryAsOfficer, DELEGATION_STATEMENT, type EntryOfficers, type EntrySignature, type EntrySigner, type OfficerCount } from '@certen.io/sdk';
import { agentBookDisableOperation, cancelByRejectVote, planReplacement, replaceAgent, reviewReplacement, reviewRevocation, DEFAULT_ACCUMULATE_RPC, revokeAgentKey, revokeGrant, revokeSeatRecord, EXPOSURE_WINDOW_STATEMENT } from '@certen.io/sdk';
import { CertenClient, CertenError, agentEnrollmentState, agentAuthorityOperation, buildPrincipalEntry, writePrincipalEntry, type AgentEnrollmentFacts, type PrincipalEntryKind, type ReplaceWrite } from '@certen.io/sdk';
import { getApiKey, getApiUrl, profileWords } from '../config.js';
import { confirmBeforeSigning, documentRows } from '../card.js';
import { resolveSigner } from '../signer.js';
import { human, isJsonMode, printOutput } from '../output.js';
import { parseRpc } from '../flag-parsers.js';
import { CliError, UsageError, EXIT } from '../errors.js';
import { submitGovernance } from './governance.js';

/**
 * `certen agent` - agent enrollment (AGT-2 WP1; transaction-controls docs/agentic/AGENT-IDENTITY.md section 3).
 *
 * `enroll-status` decides the enrollment state from chain facts and names the next step; it signs nothing.
 * `add-authority` carries out the agent's own step (name the principal's book as a required authority on the agent ADI or its
 * key book). It signs ONLY with an explicit `--sign-with` key: no context key, no only-key default, and `--json`, `--yes` or a
 * pipe never make it sign without one (standard fact F9). The principal's acceptance of that authority is the principal's
 * signature on the pending transaction (`certen pending sign`, by the principal), never something the agent's command does.
 */
export function registerAgentCommands(program: Command): void {
  const agent = program.command('agent').description('Agent enrollment: the principal\'s book on the agent ADI and key book, the registry, the Grant and the mandate');

  agent
    .command('enroll-status')
    .description('Decide the enrollment state from chain facts (JSON file) and name the next step; signs nothing')
    .requiredOption('--facts <file>', 'JSON file of AgentEnrollmentFacts read off the chain')
    .option('--require-enrolled', 'Exit 1 unless the agent is enrolled')
    .action((opts: { facts: string; requireEnrolled?: boolean }) => {
      let facts: AgentEnrollmentFacts;
      try {
        facts = JSON.parse(readFileSync(opts.facts, 'utf8')) as AgentEnrollmentFacts;
      } catch (e) {
        throw new UsageError(`enrollment facts unreadable: ${(e as Error).message}`, 'AGENT_FACTS_UNREADABLE');
      }
      const verdict = agentEnrollmentState(facts);
      printOutput(verdict as unknown as Record<string, unknown>);
      if (opts.requireEnrolled && !verdict.enrolled) {
        throw new CliError(`agent not enrolled: ${verdict.state}`, 'AGENT_NOT_ENROLLED', EXIT.FAILED, false, { state: verdict.state, next: verdict.next });
      }
    });

  agent
    .command('add-authority')
    .description('The agent names the principal\'s book as a required authority on its identity or key book (signs only with --sign-with)')
    .requiredOption('--identity <adi>', 'The agent ADI, e.g. acc://agent-7.example.acme')
    .requiredOption('--principal-book <url>', 'The principal\'s key book, e.g. acc://principal.acme/book')
    .requiredOption('--account <which>', 'identity | book')
    .option('--sign-with <key>', 'REQUIRED: the local key on the agent\'s page that signs this step')
    .option('--signer-key-page <url>', 'Sign with a specific page of the agent\'s book')
    .option('--yes', 'Say yes to the confirmation in advance; it never replaces --sign-with')
    .action(async (opts: { identity: string; principalBook: string; account: string; signWith?: string; signerKeyPage?: string; yes?: boolean }) => {
      // Refused before any request or key read: nothing signs without an explicit key (F9).
      if (!opts.signWith) {
        throw new UsageError('agent add-authority signs only with an explicit --sign-with <key>; no context or default key is used (sign_with_required)', 'SIGN_WITH_REQUIRED');
      }
      if (opts.account !== 'identity' && opts.account !== 'book') throw new UsageError('--account must be identity or book', 'USAGE_ERROR');
      let operation: Record<string, string>;
      try {
        operation = agentAuthorityOperation({ agentAdi: opts.identity, principalBook: opts.principalBook }, opts.account);
      } catch {
        throw new UsageError('the agent ADI or the principal book is malformed, or the book lies under the agent itself', 'AGENT_AUTHORITY_MALFORMED');
      }
      await submitGovernance(() => operation, { identity: opts.identity, signWith: opts.signWith, signerKeyPage: opts.signerKeyPage, yes: opts.yes, pinnedAuthority: [opts.principalBook] });
    });

  // ── the principal's side: registry entry, Grant, mandate (AGT-2 WP1, finding AGT-F20) ──
  // Each writes one entry to the principal's own data account through the gateway's two-phase governance route (create_data_account
  // when the account is absent, then write_data). Every signature is the principal's key on the principal's page: the command signs
  // ONLY with an explicit --sign-with key. --json, --yes, a pipe or a key in the environment never make it sign without one (F9).
  /** Judge what will be written before a key is opened or a request made; a refusal is the caller's input. */
  const judged = <T>(make: () => T): T => {
    try { return make(); } catch (e) {
      if (!(e instanceof CertenError)) throw e;
      switch (e.code) {
        case 'PRINCIPAL_ENTRY_NOT_PRINCIPALS': throw new UsageError(e.message, 'PRINCIPAL_ENTRY_NOT_PRINCIPALS');
        case 'PRINCIPAL_PAGE_INVALID': throw new UsageError(e.message, 'PRINCIPAL_PAGE_INVALID');
        case 'PRINCIPAL_ENTRY_REFUSED_BY_CORE': throw new UsageError(e.message, 'PRINCIPAL_ENTRY_REFUSED_BY_CORE');
        case 'INTERVENTION_MALFORMED': throw new UsageError(e.message, 'INTERVENTION_MALFORMED');
        default: throw new UsageError(e.message, 'PRINCIPAL_ENTRY_MALFORMED');
      }
    }
  };
  // ── several officers sign one entry (T-429): each on their own machine with `officer-sign` (or certen-approve.exe), then one person writes it with --signatures ──
  /** A refusal of the SDK that comes from what was given or from what Accumulate shows, and not from the gateway. */
  const ofOfficers = (e: unknown): never => {
    if (e instanceof CertenError) {
      if (e.code === 'PRINCIPAL_DELEGATION_UNCONFIRMED') throw new UsageError(`${e.message} With this command: --accept-delegated.`, 'PRINCIPAL_DELEGATION_UNCONFIRMED');
      if (e.code === 'PRINCIPAL_OFFICERS_REFUSED') throw new UsageError(e.message, 'PRINCIPAL_OFFICERS_REFUSED');
      if (e.code === 'PRINCIPAL_PAGES_UNREADABLE') throw new UsageError(e.message, 'PRINCIPAL_PAGES_UNREADABLE');
    }
    throw e;
  };
  /** Files of one signature each, as `officer-sign --out` and certen-approve.exe write them, or of a list. */
  const signaturesOf = (files: string[]): EntrySignature[] => files.flatMap((file) => {
    let v: unknown;
    try { v = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw new UsageError(`the signature file ${file} is unreadable: ${(e as Error).message}`, 'OFFICER_SIGNATURE_UNREADABLE'); }
    const list = (Array.isArray(v) ? v : [v]) as Array<Partial<EntrySignature> | null>;
    if (list.some((x) => !['alg', 'page', 'publicKey', 'signature'].every((k) => typeof (x as Record<string, unknown> | null)?.[k] === 'string') || !/^([0-9a-f]{2})+$/.test(x!.publicKey!))) throw new UsageError(`${file} holds no signature of an officer`, 'OFFICER_SIGNATURE_UNREADABLE');
    return list as EntrySignature[];
  });
  const signerWords = (s: EntrySigner): string => [`${s.page} (${s.publicKey.slice(0, 16)}...)`, ...(s.delegators ?? []).map((d) => `for ${d}`)].join(' ');
  interface OfficerOptions { signatures?: string[]; acceptDelegated?: boolean; accumulateRpc?: string }
  const officerOptions = (cmd: Command) => cmd
    .option('--signatures <file...>', "Files of the officers' signatures of the document (from `certen agent officer-sign` or certen-approve). The entry then carries exactly these; --sign-with signs only the transactions")
    .option('--accept-delegated', `Needed when an officer signed as a delegate; --yes does not replace it. ${DELEGATION_STATEMENT}`)
    .option('--accumulate-rpc <url>', 'With --signatures: the Accumulate node that the key pages are read from. Default: the public Kermit node');
  /** The officers of an entry, counted before the card, and their rows on it. Undefined: the key of --sign-with signs the entry, as always. */
  const officersFor = async (o: OfficerOptions, kind: PrincipalEntryKind, document: unknown): Promise<{ officers: EntryOfficers; rows: Array<[string, string]> } | undefined> => {
    if (!o.signatures) return undefined;
    const signatures = signaturesOf(o.signatures);
    const accumulateRpc = parseRpc(o.accumulateRpc) ?? DEFAULT_ACCUMULATE_RPC;
    const delegated = signatures.some((s) => s.delegators !== undefined);
    if (delegated && o.acceptDelegated !== true) throw new UsageError(`An officer signed as a delegate. ${DELEGATION_STATEMENT} Say that you know it with --accept-delegated. Nothing was signed or sent.`, 'PRINCIPAL_DELEGATION_UNCONFIRMED');
    const count: OfficerCount = await countEntrySigners({ accumulateRpc, kind, document, signers: signatures }).catch(ofOfficers);
    if (!count.ok) throw new UsageError(`These signatures are not enough for the ${kind}: ${count.reason}${count.detail ? ` (${count.detail})` : ''}. Nothing was signed or sent.`, 'PRINCIPAL_OFFICERS_REFUSED');
    return {
      officers: { signatures, accumulateRpc, ...(o.acceptDelegated ? { acceptDelegated: true } : {}) },
      rows: [...signatures.map((s): [string, string] => ['officer', signerWords(s)]), ['they count', count.words], ...(delegated ? [['readers', DELEGATION_STATEMENT] as [string, string]] : [])],
    };
  };
  agent
    .command('officer-sign')
    .description("One officer signs a Grant, a registration or a mandate of the organisation, on its key page or as a delegate; nothing is sent (signs only with --sign-with)")
    .requiredOption('--document <file>', 'JSON file of the document, the same file for every officer')
    .requiredOption('--page <url>', "The officer's own key page")
    .option('--delegators <urls>', "When that page's book is a delegate: the key pages signed for, separated by commas, nearest first; the last is the organisation's")
    .option('--signatures <file...>', 'Signatures that are there already, so that the count shown includes them')
    .option('--accumulate-rpc <url>', 'The Accumulate node that the key pages are read from. Default: the public Kermit node')
    .option('--out <file>', 'Write the signature to this file, for --signatures')
    .option('--sign-with <key>', 'REQUIRED: the local key of the officer')
    .option('--yes', 'Say yes to the confirmation in advance; it never replaces --sign-with')
    .action(async (opts: { document: string; page: string; delegators?: string; signatures?: string[]; accumulateRpc?: string; out?: string; signWith?: string; yes?: boolean }) => {
      if (!opts.signWith) throw new UsageError('agent officer-sign signs only with an explicit --sign-with <key>; no context, environment or default key is used (sign_with_required)', 'SIGN_WITH_REQUIRED');
      let document: Record<string, unknown>;
      try { document = JSON.parse(readFileSync(opts.document, 'utf8')) as Record<string, unknown>; } catch (e) { throw new UsageError(`the document is unreadable: ${(e as Error).message}`, 'PRINCIPAL_DOCUMENT_UNREADABLE'); }
      const kinds: Record<string, PrincipalEntryKind> = { 'certen.grant/v1': 'grant', 'certen.subject/v2': 'registration', 'certen.mandate/v1': 'mandate' };
      const kind = kinds[String(document?.schema)];
      if (kind === undefined) throw new UsageError('the document is no Grant, registration or mandate (schema)', 'PRINCIPAL_ENTRY_MALFORMED');
      const delegators = opts.delegators === undefined ? undefined : opts.delegators.split(',').map((x) => x.trim());
      const before = signaturesOf(opts.signatures ?? []);
      // The document and the path are judged before the key is opened.
      const blank = judged(() => signEntryAsOfficer({ kind, document, page: opts.page, delegators, signer: { publicKey: '00'.repeat(32), sign: () => '00'.repeat(64) } }));
      const signer = await resolveSigner(opts.signWith);
      const self: EntrySigner = { page: blank.page, publicKey: signer.publicKey, ...(blank.delegators ? { delegators: blank.delegators } : {}) };
      const count: OfficerCount = await countEntrySigners({ accumulateRpc: parseRpc(opts.accumulateRpc) ?? DEFAULT_ACCUMULATE_RPC, kind, document, signers: [...before, self] }).catch(ofOfficers);
      if (!count.ok && count.reason !== 'threshold_not_met') throw new UsageError(`This signature would not count: ${count.reason}${count.detail ? ` (${count.detail})` : ''}. Nothing was signed.`, 'PRINCIPAL_OFFICERS_REFUSED');
      await confirmBeforeSigning({
        headline: `Sign this ${kind} as an officer; nothing is sent`,
        rows: [...documentRows(document), ['signed by', signerWords(self)], ['would count', `${count.words || count.detail || count.reason}${count.ok ? ', enough' : ', not enough yet'}`], ...(self.delegators ? [['readers', DELEGATION_STATEMENT] as [string, string]] : [])],
        keyName: opts.signWith, fromContext: [], summary: 'opened after the yes',
      }, { yes: opts.yes });
      const signature = judged(() => signEntryAsOfficer({ kind, document, page: opts.page, delegators, signer: { publicKey: signer.publicKey, sign: (h: string) => signer.sign(h) } }));
      if (opts.out !== undefined) {
        try { writeFileSync(opts.out, `${JSON.stringify(signature)}\n`, { flag: 'wx' }); } catch (e) { throw new UsageError(`the signature could not be written to ${opts.out} (a file that is there is kept): ${(e as Error).message}`, 'OFFICER_SIGNATURE_UNWRITTEN'); }
      }
      printOutput({ signature, enough: count.ok, counted: count.counted, count: count.words, ...(opts.out !== undefined ? { file: opts.out } : {}) });
    });

  /** The SDK makes an account that is not there, in a transaction of its own that needs a signature too. */
  const accountFirst = (accounts: string[]): string => `up to: for each document one for itself and one for its transaction; one more first for each account that is not there yet and is made: ${accounts.join(', ')}`;
  const principalCommand = (name: string, kind: PrincipalEntryKind, what: string) => officerOptions(agent
    .command(name)
    .description(`The principal ${what} (signs only with --sign-with)`)
    .requiredOption('--identity <adi>', 'The PRINCIPAL ADI, e.g. acc://harbor-mfg.acme')
    .requiredOption('--document <file>', `JSON file of the ${kind} document`)
    .option('--sign-with <key>', "REQUIRED: the local key on the principal's page that signs the entry and its transactions")
    .option('--signer-key-page <url>', "The principal's page that signs (default <identity>/book/1)")
    .option('--yes', 'Say yes to the confirmation in advance; it never replaces --sign-with'))
    .action(async (opts: OfficerOptions & { identity: string; document: string; signWith?: string; signerKeyPage?: string; yes?: boolean }) => {
      // Refused before any file, key or request is read: nothing signs without an explicit key (F9).
      if (!opts.signWith) throw new UsageError(`agent ${name} signs only with an explicit --sign-with <key>; no context, environment or default key is used (sign_with_required)`, 'SIGN_WITH_REQUIRED');
      let document: unknown;
      try {
        document = JSON.parse(readFileSync(opts.document, 'utf8'));
      } catch (e) {
        throw new UsageError(`the ${kind} document is unreadable: ${(e as Error).message}`, 'PRINCIPAL_DOCUMENT_UNREADABLE');
      }
      const principal = opts.identity.toLowerCase().replace(/\/+$/, '');
      const page = (opts.signerKeyPage ?? `${principal}/book/1`).toLowerCase();
      // The entry is built (and refused) before any key is opened or request made: the person then reads the account and the payload hash.
      const preview = judged(() => buildPrincipalEntry({ kind, principal, page, document, signer: { publicKey: '00'.repeat(32), sign: () => '00'.repeat(64) } }));
      const by = await officersFor(opts, kind, document);
      const signer = await resolveSigner(opts.signWith);
      await confirmBeforeSigning({
        headline: `Write the ${kind} of ${principal} to ${preview.account}`,
        rows: [
          ['account', preview.account], ...documentRows(document), ['payload', `${preview.tag} ${preview.hash}`],
          ...(by?.rows ?? []), ['signatures', by ? `one for its transaction; one more first if ${preview.account} is not there yet and is made` : accountFirst([preview.account])], ['signed by', `${page} (${signer.publicKey.slice(0, 16)}...)`],
        ],
        keyName: opts.signWith,
        fromContext: [],
        summary: 'opened after the yes',
      }, { yes: opts.yes });
      const client = new CertenClient({ apiKey: await getApiKey(), baseUrl: getApiUrl() });
      const r = await writePrincipalEntry(client, { kind, principal, page, document, signer: { publicKey: signer.publicKey, sign: (h: string) => signer.sign(h) }, ...(by ? { officers: by.officers } : {}) }).catch(ofOfficers);
      printOutput({ account: r.entry.account, payloadTag: r.entry.tag, payloadHash: r.entry.hash, accountCreated: r.accountCreated, createTx: r.createTx ?? null, writeTx: r.writeTx ?? null, writeOperationId: r.writeOperationId, ...(r.officers ? { officers: r.officers.words } : {}) });
    });
  principalCommand('register', 'registration', 'registers its agent in its registry (certen-subjects, subject type agent)');
  principalCommand('issue-grant', 'grant', "issues the agent's Grant (certen-grants)");
  principalCommand('issue-mandate', 'mandate', "signs the agent's mandate (certen-mandates)");

  // ── AGT-3: revoke, cancel by reject vote, replace (the principal's person-held acts; docs/agentic/INTERVENTION.md) ──
  // Each signs ONLY with an explicit --sign-with key (F9) and prints the exposure-window truth (DEC-2): before final approval a required
  // authority's reject vote or key removal stops the action; after certification exposure is limited to the exact approved action inside
  // its window; there is no on-chain cancel. Each prints `seatRecord` (AGT-F135): the form the named person submits at the seat
  // (POST /agents/interventions) so the act is recorded in the seat's decision log; the CLI holds no person session and records nothing there.
  const exposure = `Exposure window: ${EXPOSURE_WINDOW_STATEMENT}`;
  const intervention = (cmd: Command) => cmd
    .requiredOption('--seat <seat>', 'The named seat that acts, e.g. seat:harbor-supervisor')
    .requiredOption('--reason <text>', 'Why, in at least 10 characters')
    .option('--sign-with <key>', "REQUIRED: the local key that signs (the principal's, or for cancel the required authority's)")
    .option('--yes', 'Say yes to the confirmation in advance; it never replaces --sign-with');
  const needKey = (name: string, signWith: string | undefined) => {
    if (!signWith) throw new UsageError(`agent ${name} signs only with an explicit --sign-with <key>; no context, environment or default key is used (sign_with_required). ${exposure}`, 'SIGN_WITH_REQUIRED');
  };
  const readDoc = (file: string, what: string): unknown => {
    try { return JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw new UsageError(`the ${what} is unreadable: ${(e as Error).message}`, 'PRINCIPAL_DOCUMENT_UNREADABLE'); }
  };
  /** A member of a document as the card shows it. The document is judged later, by the core, so here it can still be anything. */
  const stated = (doc: unknown, ...path: string[]): string => {
    const value = path.reduce<unknown>((o, k) => (o as Record<string, unknown> | null | undefined)?.[k], doc);
    return typeof value === 'string' ? value : '(not stated)';
  };
  const secondsOf = (v: string | undefined): number | undefined => {
    if (v === undefined) return undefined;
    if (!/^[1-9][0-9]{0,12}$/.test(v)) throw new UsageError('--issued-at takes Unix seconds', 'INTERVENTION_MALFORMED');
    return Number(v);
  };
  const held = (o: { seat: string; reason: string }): Array<[string, string]> => [['seat', o.seat], ['reason', o.reason], ['exposure', EXPOSURE_WINDOW_STATEMENT]];
  const asUsage = (e: unknown): never => {
    if (e instanceof CertenError && e.code === 'INTERVENTION_MALFORMED') throw new UsageError(e.message, 'INTERVENTION_MALFORMED');
    throw e;
  };
  /** A file as every shell of Windows takes it: Git Bash drops the backslashes of a path without quotes. Elsewhere a backslash is a part of the name. */
  const fileWord = (path: string): string => (process.platform === 'win32' ? path.replace(/\\/g, '/') : path);
  /** A command line as it can be typed again. */
  const commandOf = (words: string[]): string => words.map((w) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `"${w.replace(/(["$`])/g, '\\$1')}"`)).join(' ');
  const revokeCommand = (principal: string, page: string, key: string): string => `${commandOf(['certen', ...profileWords()])} agent revoke --identity ${principal} --signer-key-page ${page} --sign-with ${commandOf([key])} --grant <file of its Grant> --agent-page <its key page> --agent-key-hash <hash of its key> --revocation-key-hash <hash of a key of yours> --seat <seat> --reason <why>`;
  const clientNow = async () => new CertenClient({ apiKey: await getApiKey(), baseUrl: getApiUrl() });

  agent
    .command('revocation')
    .description('Print the Grant that revokes this one, for the officers to sign (`officer-sign`); signs and sends nothing')
    .requiredOption('--grant <file>', 'JSON file of the Grant head being revoked')
    .option('--issued-at <seconds>', 'Its time in Unix seconds (default now); give the same one to `agent revoke`')
    .option('--out <file>', 'Write it to this file')
    .action((opts: { grant: string; issuedAt?: string; out?: string }) => {
      const document = judged(() => revocationOf(readDoc(opts.grant, 'Grant'), secondsOf(opts.issuedAt) ?? Math.floor(Date.now() / 1000)));
      if (opts.out !== undefined) {
        try { writeFileSync(opts.out, `${JSON.stringify(document)}\n`, { flag: 'wx' }); } catch (e) { throw new UsageError(`the revocation could not be written to ${opts.out} (a file that is there is kept): ${(e as Error).message}`, 'PRINCIPAL_DOCUMENT_UNWRITTEN'); }
      }
      printOutput({ document, issuedAt: document.issuedAt, ...(opts.out !== undefined ? { file: opts.out } : {}) });
    });

  intervention(officerOptions(agent
    .command('revoke')
    .description(`Revoke an agent: supersede its Grant with an empty validity and, with --agent-page, remove its key with the owner's page (signs only with --sign-with). ${EXPOSURE_WINDOW_STATEMENT}`)
    .requiredOption('--identity <adi>', 'The PRINCIPAL ADI')
    .requiredOption('--grant <file>', 'JSON file of the Grant head being revoked')
    .option('--agent-page <url>', "The agent's key page whose key the owner removes")
    .option('--agent-key-hash <hex>', "sha256 of the agent's key on that page")
    .option('--revocation-key-hash <hex>', 'sha256 of an OWNER-held key added to the agent page in the same transaction (Accumulate refuses to delete the last key of page 1)')
    .option('--signer-key-page <url>', "The principal's page that signs (default <identity>/book/1)")
    .option('--issued-at <seconds>', 'With --signatures: the time in the revocation that the officers signed (`agent revocation`)')))
    .action(async (opts: OfficerOptions & { issuedAt?: string; identity: string; grant: string; agentPage?: string; agentKeyHash?: string; revocationKeyHash?: string; signerKeyPage?: string; seat: string; reason: string; signWith?: string; yes?: boolean }) => {
      needKey('revoke', opts.signWith);
      if (Boolean(opts.agentPage) !== Boolean(opts.agentKeyHash) || Boolean(opts.agentPage) !== Boolean(opts.revocationKeyHash)) throw new UsageError('--agent-page, --agent-key-hash and --revocation-key-hash go together', 'INTERVENTION_MALFORMED');
      const head = readDoc(opts.grant, 'Grant');
      const issuedAt = secondsOf(opts.issuedAt);
      if (opts.signatures && issuedAt === undefined) throw new UsageError('--signatures needs --issued-at: the officers signed a revocation of one time', 'INTERVENTION_MALFORMED');
      const principal = opts.identity.toLowerCase().replace(/\/+$/, '');
      const page = (opts.signerKeyPage ?? `${principal}/book/1`).toLowerCase();
      // Both halves are judged before the first is written: a mistyped key would else be refused when the Grant has already ended.
      const keyChange = opts.agentPage ? { agentPage: opts.agentPage, keyHash: opts.agentKeyHash!, revocationKeyHash: opts.revocationKeyHash! } : undefined;
      judged(() => reviewRevocation({ principal, page, head, ...(issuedAt !== undefined ? { issuedAt } : {}), key: keyChange, seat: opts.seat, reason: opts.reason }));
      const by = await officersFor(opts, 'grant', opts.signatures ? judged(() => revocationOf(head, issuedAt!)) : undefined);
      const signer = await resolveSigner(opts.signWith!);
      await confirmBeforeSigning({ headline: `Revoke the agent Grant of ${principal}`, rows: [['grant', `${stated(head, 'grantId')} of ${stated(head, 'subject', 'adi')}: its validity becomes empty`], ...(by?.rows ?? []), ...(opts.agentPage ? [['key', `on ${opts.agentPage}: add ${opts.revocationKeyHash}, remove ${opts.agentKeyHash}`] as [string, string]] : []), ['signatures', `up to: ${by ? 'one for the transaction of the ended Grant' : 'one for the ended Grant and one for its transaction'}${opts.agentPage ? ', then one for the key change' : ''}; one more first if ${principal}/certen-grants is not there yet and is made`], ['signed by', page], ...held(opts)], keyName: opts.signWith!, fromContext: [], summary: 'opened after the yes' }, { yes: opts.yes });
      const client = await clientNow();
      const sign = { publicKey: signer.publicKey, sign: (h: string) => signer.sign(h) };
      const grant = await revokeGrant(client, { principal, page, head, ...(issuedAt !== undefined ? { issuedAt } : {}), signer: sign, seat: opts.seat, reason: opts.reason, ...(by ? { officers: by.officers } : {}) }).catch(ofOfficers).catch(asUsage);
      const key = opts.agentPage ? await revokeAgentKey(client, { principal, page, agentPage: opts.agentPage, keyHash: opts.agentKeyHash!, revocationKeyHash: opts.revocationKeyHash!, signer: sign, seat: opts.seat, reason: opts.reason }).catch(asUsage) : null;
      const record = key ? revokeSeatRecord(grant, key) : grant;
      printOutput({ grant: { account: grant.entry.account, payloadHash: grant.entry.hash, writeTx: grant.writeTx ?? null }, key: key ? { agentPage: key.agentPage, txHash: key.txHash ?? null } : null, seat: opts.seat, reason: opts.reason, exposureWindow: EXPOSURE_WINDOW_STATEMENT, seatRecord: record.seatRecord, recordedAtSeat: record.recordedAtSeat, seatRecordStatement: record.seatRecordStatement });
    });

  // AGT-F28: the enrollment step that disables the agent's OWN book as an authority of its key book (the agent proposes, the principal
  // co-signs the pending transaction: UpdateAccountAuth needs every authority's vote). Signs only with --sign-with.
  agent
    .command('disable-book')
    .description("The agent proposes disabling its own book as an authority of its key book, so key-page changes need the principal alone (signs only with --sign-with)")
    .requiredOption('--identity <adi>', 'The agent ADI')
    .option('--sign-with <key>', "REQUIRED: the local key on the agent's page")
    .option('--signer-key-page <url>', "Sign with a specific page of the agent's book")
    .option('--yes', 'Say yes to the confirmation in advance; it never replaces --sign-with')
    .action(async (opts: { identity: string; signWith?: string; signerKeyPage?: string; yes?: boolean }) => {
      if (!opts.signWith) throw new UsageError('agent disable-book signs only with an explicit --sign-with <key>; no context or default key is used (sign_with_required)', 'SIGN_WITH_REQUIRED');
      let operation: Record<string, string>;
      try { operation = agentBookDisableOperation(opts.identity.toLowerCase().replace(/\/+$/, '')); } catch { throw new UsageError('the agent ADI is malformed', 'AGENT_AUTHORITY_MALFORMED'); }
      await submitGovernance(() => operation, { identity: opts.identity, signWith: opts.signWith, signerKeyPage: opts.signerKeyPage, yes: opts.yes });
    });

  intervention(agent
    .command('cancel <tx>')
    .description(`Cancel a pending transaction by a REJECT vote of a required authority (signs only with --sign-with). ${EXPOSURE_WINDOW_STATEMENT}`)
    .requiredOption('--identity <adi>', 'The identity the vote is cast as')
    .requiredOption('--subject <adi>', "The agent ADI whose pending transaction is rejected (the seat record's subject)")
    .requiredOption('--signer-url <url>', "The required authority's key page that votes"))
    .action(async (tx: string, opts: { identity: string; subject: string; signerUrl: string; seat: string; reason: string; signWith?: string; yes?: boolean }) => {
      needKey('cancel', opts.signWith);
      const signer = await resolveSigner(opts.signWith!);
      await confirmBeforeSigning({ headline: `Cast a REJECT vote on pending transaction ${tx}`, rows: [['agent', opts.subject], ['signed by', opts.signerUrl], ...held(opts)], keyName: opts.signWith!, fromContext: [], summary: 'opened after the yes' }, { yes: opts.yes });
      const r = await cancelByRejectVote(await clientNow(), { identity: opts.identity, subject: opts.subject, txHash: tx, signerUrl: opts.signerUrl, signer: { publicKey: signer.publicKey, sign: (h: string) => signer.sign(h) }, seat: opts.seat, reason: opts.reason }).catch(asUsage);
      printOutput(r as unknown as Record<string, unknown>);
    });

  intervention(agent
    .command('replace')
    .description(`Replace an agent: retire its registration, register the new agent and issue its own Grant (signs only with --sign-with). Run again after a stop, it goes on where it stopped. The old agent's Grant and key are not ended: certen agent revoke does that. ${EXPOSURE_WINDOW_STATEMENT}`)
    .requiredOption('--identity <adi>', 'The PRINCIPAL ADI')
    .requiredOption('--retire <file>', "JSON file of the old agent's next registration version, status retired")
    .requiredOption('--register <file>', 'JSON file of the new agent registration')
    .requiredOption('--grant <file>', "JSON file of the new agent's Grant")
    .option('--accumulate-rpc <url>', 'The Accumulate node that says what is registered already, so that nothing is written twice. Default: the public Kermit node, never one that the gateway names')
    .option('--signer-key-page <url>', "The principal's page that signs (default <identity>/book/1)"))
    .action(async (opts: { identity: string; retire: string; register: string; grant: string; accumulateRpc?: string; signerKeyPage?: string; seat: string; reason: string; signWith?: string; yes?: boolean }) => {
      needKey('replace', opts.signWith);
      const [retiredRegistration, newRegistration, newGrant] = [readDoc(opts.retire, 'retired registration'), readDoc(opts.register, 'new registration'), readDoc(opts.grant, 'new Grant')];
      const principal = opts.identity.toLowerCase().replace(/\/+$/, '');
      const page = (opts.signerKeyPage ?? `${principal}/book/1`).toLowerCase();
      const accumulateRpc = parseRpc(opts.accumulateRpc) ?? DEFAULT_ACCUMULATE_RPC;
      const documents = { principal, page, retiredRegistration, newRegistration, newGrant, seat: opts.seat, reason: opts.reason };
      // All of it is judged before the card and the first write, first by itself and then beside what stands on Accumulate: a Grant refused later would leave the old agent retired and the new one without a Grant.
      judged(() => reviewReplacement(documents));
      const plan = await planReplacement(documents, { accumulateRpc });
      const steps = [['retire', plan.retired], ['register', plan.registered], ['grant', plan.grant]] as const;
      const there = steps.filter(([, w]) => w.state !== 'to write'), left = steps.filter(([, w]) => w.state === 'to write');
      const signer = await resolveSigner(opts.signWith!);
      const old = stated(retiredRegistration, 'adi');
      if (left.length > 0) await confirmBeforeSigning({ headline: `Replace an agent of ${principal}`, rows: [['retire', old], ['register', stated(newRegistration, 'adi')], ['grant', `${stated(newGrant, 'grantId')} to ${stated(newGrant, 'subject', 'adi')}`],
        ...plan.notes.map((n): [string, string] => ['note', n]),
        ['stays valid', `the Grant and the key of ${old}: this does not end them. ${revokeCommand(principal, page, opts.signWith!)} ends both`],
        ...documentRows(retiredRegistration, 'retired'), ...documentRows(newRegistration, 'registration'), ...documentRows(newGrant, 'grant'),
        ...(there.length ? [['there already', there.map(([name, w]) => `${name} (transaction ${w.tx}${w.state === 'waiting' ? ', waits for more signatures' : ''}${w.followedBy ? `; another entry came after it, and that one counts: ${w.followedBy}` : ''})`).join(', ') + ': not written again'] as [string, string]] : []),
        ['order', `${left.length === 3 ? 'three writes' : `left to write: ${left.map(([name]) => name).join(', ')}`}, one after the other${left.length === 3 ? ': retire, register, grant' : ''}. After a stop in between, the same command goes on: it reads Accumulate first and writes nothing twice`],
        ['compared', `with what stands on Accumulate, by ${new URL(accumulateRpc).host}: the retirement follows the registration that stands, and neither the new agent nor the grantId has another entry`],
        ['signatures', accountFirst([`${principal}/certen-subjects`, `${principal}/certen-grants`])], ['signed by', page], ...held(opts)], keyName: opts.signWith!, fromContext: [], summary: 'opened after the yes' }, { yes: opts.yes });
      // An address of a node that can hold a key is not said again; a plain one is, so that the command can be run as it stands.
      const at = new URL(accumulateRpc), plainNode = !at.username && !at.password && !at.search && !at.hash && /^\/(v\d+\/?)?$/.test(at.pathname);
      const command = commandOf(['certen', ...profileWords(), 'agent', 'replace', '--identity', opts.identity, '--retire', fileWord(opts.retire), '--register', fileWord(opts.register), '--grant', fileWord(opts.grant), '--seat', opts.seat, '--reason', opts.reason, '--sign-with', opts.signWith!,
        ...(opts.accumulateRpc ? ['--accumulate-rpc', plainNode ? opts.accumulateRpc : '<the same node>'] : []), ...(opts.signerKeyPage ? ['--signer-key-page', opts.signerKeyPage] : [])]);
      const r = await replaceAgent(await clientNow(), { ...documents, signer: { publicKey: signer.publicKey, sign: (h: string) => signer.sign(h) }, accumulateRpc, reviewed: plan, command }).catch(asUsage);
      if (!isJsonMode()) for (const line of r.say) human(`  ${line}`);
      const write = (w: ReplaceWrite) => ({ payloadHash: w.entry.hash, status: w.status, alreadyThere: w.alreadyThere, writeTx: w.writeTx ?? null, writeOperationId: w.writeOperationId ?? null, ...(w.insteadOf ? { insteadOf: w.insteadOf } : {}), ...(w.followedBy ? { followedBy: w.followedBy } : {}) });
      printOutput({ oldAgentRetired: r.oldAgentRetired, writes: { retire: write(r.retired), register: write(r.registered), grant: write(r.grant) }, say: r.say, seat: r.seat, reason: r.reason, exposureWindow: r.exposureWindow, seatRecord: r.seatRecord, recordedAtSeat: r.recordedAtSeat, seatRecordStatement: r.seatRecordStatement });
    });
}
