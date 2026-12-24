import { Command } from 'commander';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CertenClient, CertenError, fetchSharedProof, decodeSharedBundle, type ChainReceipt } from '@certen.io/sdk';
import { kernelPaymentOf, readEvidenceFile, sharedEvidenceOf, type PaymentEvidenceSource } from '@certen.io/sdk/verify';
import { registerProofVerify } from './proof-verify.js';
import { registerProofVerifyIdentity } from './proof-verify-identity.js';
import { getApiKey, getApiUrl } from '../config.js';
import { printOutput, hint, human, isJsonMode } from '../output.js';
import { CliError, UsageError, EXIT } from '../errors.js';
import { uuidArg } from '../next-step.js';

/**
 * `certen proof` — the evidence the whole product exists to produce.
 *
 * Eleven proof endpoints shipped with no CLI surface at all, so retrieving the deliverable meant
 * curl. That is the gap this closes.
 *
 * **The design is shaped by a fact about production: the proof-service and Accumulate fail
 * independently.** `proof/{id}`, `/bundle` and `/custody` come from the proof-service;
 * `proof/tx/{hash}/receipt` is read live from Accumulate. When the proof-service is down the
 * first three return 502 — with a plain-text body — while the receipt keeps working. On the live
 * gateway today, that is exactly the state: every proof-service read 502s and every receipt
 * succeeds.
 *
 * So a command that reported "no proof" on a 502 would be wrong in the most damaging way
 * available: telling someone their evidence does not exist when it does. Every read here falls
 * back to the receipt and says which source answered.
 */

/** The evidence of a payment from a kernel account is several files, each named by its SHA-256: `--out` is a folder, and each file is one that `certen-verify` takes. */
async function openPayment(link: string, shared: { expires_at: string; view_count: number }, src: PaymentEvidenceSource, out: string | undefined): Promise<void> {
  const refs = [...(src.evidence.evm_legs ?? []).flatMap((l) => (l.file ? [l.file.sha256] : [])), ...src.evidence.legs.flatMap((l) => [l.entry.sha256, l.release.sha256, ...l.bundles.map((b) => b.sha256)])];
  const written: string[] = [];
  if (out) {
    mkdirSync(out);                                                           // it refuses a folder that is there: nothing of yours is written over
    for (const sha of new Set(refs)) {
      const bytes = await readEvidenceFile(src, sha);
      const path = join(out, bytes[0] === 0x7b ? `${sha}.json` : sha);
      writeFileSync(path, bytes);
      written.push(path);
    }
  }
  printOutput({ evidence: src.evidence, expires_at: shared.expires_at, view_count: shared.view_count, ...(out ? { written_to: out, files: written } : {}) } as unknown as Record<string, unknown>);
  if (isJsonMode()) return;
  human('');
  if (out) human(`  ${written.length} evidence files written to ${out}.`);
  human(`  This link expires ${shared.expires_at}.`);
  hint(`certen proof verify ${link}   # check it here`);
}

async function getClient(): Promise<CertenClient> {
  return new CertenClient({ apiKey: await getApiKey(), baseUrl: getApiUrl() });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64 = /^(0x)?[0-9a-f]{64}$/i;

/**
 * Pull a 64-hex transaction hash out of whatever the gateway called one.
 *
 * `accum_tx_hash` arrives as a full ACME URL in practice —
 * `acc://<64hex>@campaign-714942.acme/data` — not as a bare hash. Passing that string to
 * `/v1/proof/tx/{hash}/receipt` 404s, and the reason is invisible unless you know the shape.
 */
function extractTxHash(value: string | undefined | null): string | undefined {
  if (!value) return undefined;
  return String(value).match(/([a-f0-9]{64})/i)?.[1];
}

/**
 * The verdict, applied identically in both output modes.
 *
 * Shared so that adding an output branch can never again skip it. A verification command that
 * exits 0 on an unverified proof is worse than no command at all.
 */
function failIfNotIncluded(inclusion: boolean): void {
  if (inclusion) return;
  throw new CliError(
    'Inclusion could not be established from this receipt.',
    'INCLUSION_NOT_ESTABLISHED',
    EXIT.FAILED,
  );
}

/** A 5xx means the source is unavailable, which is categorically not "the proof does not exist". */
function isUnavailable(err: unknown): boolean {
  return err instanceof CertenError && err.status >= 500;
}

interface Resolved {
  proofId?: string;
  txHash?: string;
  intentId?: string;
  status?: string;
}

/**
 * Work out what the user gave us and what it points at.
 *
 * Accepts a proof id, an intent id, or a transaction hash, because at the moment someone wants a
 * proof they have whichever of the three their last command printed — and making them work out
 * which kind it is, then pick a matching subcommand, is a step that buys nothing.
 */
async function resolveTarget(client: CertenClient, id: string): Promise<Resolved> {
  if (HEX64.test(id)) return { txHash: id.replace(/^0x/, '') };

  if (!UUID.test(id)) {
    throw new UsageError(
      `"${id}" is not a proof id, an intent id, or a transaction hash. `
      + 'Pass a UUID or a 64-character hex hash.',
      'INVALID_PROOF_TARGET',
    );
  }

  // A UUID could be either a proof id or an intent id. Try it as an intent first: that read is
  // served by the gateway's own database rather than the proof-service, so it answers even when
  // the proof-service is down — and it is the id a user is far more likely to be holding.
  try {
    const intent = await client.transaction.get(id) as unknown as {
      proof_id?: string; accum_tx_hash?: string; status?: string;
    };
    return {
      intentId: id,
      // Empty string, not undefined, is what a proof-less intent actually carries. Every
      // completed intent on the live gateway today has `proof_id: ""`.
      proofId: intent.proof_id || undefined,
      txHash: extractTxHash(intent.accum_tx_hash),
      status: intent.status,
    };
  } catch (err) {
    if (err instanceof CertenError && err.status === 404) return { proofId: id };
    throw err;
  }
}

/** Render a receipt for a human, leading with the field that decides whether it proves anything. */
function describeReceipt(receipt: ChainReceipt): void {
  human('');
  human(`  Accumulate receipt for ${receipt.tx_hash}`);
  human(`    status        ${receipt.status}`);
  human(`    anchored      ${receipt.anchored}`);
  if (receipt.tx_type) human(`    tx_type       ${receipt.tx_type}`);
  if (receipt.principal) human(`    principal     ${receipt.principal}`);
  if (receipt.block_time) human(`    block_time    ${receipt.block_time}`);
  if (receipt.receipt?.anchor) human(`    anchor        ${receipt.receipt.anchor}`);
  human('');
  if (!receipt.anchored) {
    // Delivered and anchored are different claims. Only the second is checkable against a root a
    // counterparty obtained independently, which is the only kind of check that means anything.
    human('  NOT ANCHORED YET — delivered, but there is no inclusion proof to check against a');
    human('  block root until it anchors. Try again shortly.');
    human('');
  }
}

export function registerProofCommands(program: Command): void {
  const proof = program.command('proof').description('Proofs — the evidence you hand a counterparty');

  proof
    .command('get <id>')
    .description('Get a proof by proof id, intent id, or transaction hash')
    .action(async (id: string) => {
      const client = await getClient();
      const target = await resolveTarget(client, id);

      let serviceDown = 0;

      if (target.proofId) {
        try {
          const artifact = await client.proof.get(target.proofId);
          printOutput({ source: 'proof-service', proof_id: target.proofId, proof: artifact });
          if (!isJsonMode()) {
            hint('');
            hint(`Full bundle: certen proof bundle ${target.proofId}`);
          }
          return;
        } catch (err) {
          if (!isUnavailable(err)) throw err;
          serviceDown = (err as CertenError).status;
          if (!isJsonMode() && target.txHash) {
            hint(`The proof-service is unavailable (${serviceDown}). `
              + 'Falling back to the Accumulate receipt, which is read from the network directly.');
          }
        }
      }

      if (!target.txHash) {
        // Three genuinely different situations, and only one of them is "there is nothing here".
        // Reporting a 502 as "nothing found" tells someone their evidence does not exist when it
        // does — the worst available answer, and the one the naive version gave.
        if (serviceDown) {
          throw new CliError(
            `The proof-service is unavailable (${serviceDown}), so proof ${target.proofId} could not `
            + 'be read. This does NOT mean the proof is missing — it means the service that serves '
            + 'it is down. If you have the intent id, its Accumulate receipt is readable directly: '
            + 'certen proof get <intent-id>',
            'PROOF_SERVICE_UNAVAILABLE',
            // Retryable: the proof is presumably fine and the service will come back.
            EXIT.FAILED,
            true,
          );
        }
        throw new CliError(
          target.intentId
            ? `Intent ${target.intentId} is "${target.status ?? 'unknown'}" and carries neither a proof `
              + 'nor an Accumulate transaction hash yet. Wait for it to reach a terminal state: '
              + `certen tx status ${target.intentId} --wait`
            : `Nothing found for ${id}.`,
          'NO_PROOF_AVAILABLE',
          EXIT.FAILED,
          false,
          undefined,
          target.intentId ? `certen tx status ${uuidArg(target.intentId, '<intent-id>')} --wait` : undefined,
        );
      }

      // The receipt path. This is the normal case for governance and authorization transactions,
      // which have no proof_id by design — an empty proof lookup there is not a bug.
      const receipt = await client.proof.receipt(target.txHash);

      // The merkle path is the substance of the receipt and is the point of the JSON output — and
      // it is fourteen sibling hashes, which the table renderer flattens onto one unreadable line.
      // Machines get all of it; the human summary below carries the anchor, which is the part a
      // person actually checks.
      if (isJsonMode()) {
        printOutput({
          source: 'accumulate-receipt',
          tx_hash: receipt.tx_hash,
          status: receipt.status,
          anchored: receipt.anchored,
          tx_type: receipt.tx_type ?? null,
          principal: receipt.principal ?? null,
          block_time: receipt.block_time ?? null,
          receipt: receipt.receipt ?? null,
        });
        return;
      }

      describeReceipt(receipt);
      hint(`Full merkle path: certen --json proof get ${id}`);
      hint(`What this does and does not prove: certen proof verify ${id}`);
    });

  proof
    .command('bundle <proofId>')
    .description('Download the full proof bundle to a file')
    .option('--out <path>', 'Where to write it (default ./proof-<id>.<ext>)')
    .action(async (proofId: string, opts: { out?: string }) => {
      const client = await getClient();
      const { data, contentType } = await client.proof.bundle(proofId).catch((err: unknown) => {
        if (isUnavailable(err)) {
          throw new CliError(
            `The proof-service is unavailable (${(err as CertenError).status}), so the bundle cannot `
            + 'be downloaded right now. The proof is not lost — this is the service that packages '
            + `it. The Accumulate receipt is still readable: certen proof get ${proofId}`,
            'PROOF_SERVICE_UNAVAILABLE',
            EXIT.FAILED,
          );
        }
        throw err;
      });

      // The gateway streams octet-stream for binary downstreams and JSON otherwise, so the
      // extension follows what actually arrived rather than an assumption.
      const ext = contentType.includes('json') ? 'json' : 'bin';
      const path = opts.out ?? `./proof-${proofId}.${ext}`;
      writeFileSync(path, data);

      printOutput({ proof_id: proofId, path, bytes: data.length, content_type: contentType });
      if (!isJsonMode()) {
        hint('');
        hint(`Hand this to your counterparty. What they should check: certen proof verify @${path}`);
      }
    });

  proof
    .command('custody <proofId>')
    .description('Show the custody chain for a proof')
    .action(async (proofId: string) => {
      const client = await getClient();
      const custody = await client.proof.custody(proofId).catch((err: unknown) => {
        if (isUnavailable(err)) {
          throw new CliError(
            `The proof-service is unavailable (${(err as CertenError).status}). Custody is served by `
            + 'that service and has no independent fallback.',
            'PROOF_SERVICE_UNAVAILABLE',
            EXIT.FAILED,
          );
        }
        throw err;
      });
      printOutput(custody as Record<string, unknown>);
    });

  // ── sharing ───────────────────────────────────────────────────────────────────────────────────

  proof
    .command('share <id>')
    .description('Mint a link a counterparty can open without an API key: to a proof, by its proof id, or to the evidence of a payment from a kernel account, by its intent id')
    .option('--label <label>', 'What this share is for — shown in `proof shares`')
    .option('--hours <n>', 'Lifetime in hours (default 72, gateway cap 2160)', parseInt)
    .option('--max-views <n>', 'Stop resolving after this many opens', parseInt)
    // Deprecated: this flag took SECONDS and the SDK put the number on the wire as HOURS, so
    // --expires-in 259200 asked for 259200 hours. Kept as an alias that converts, so a script
    // written against it keeps working and gets the lifetime it meant.
    .option('--expires-in <seconds>', 'Deprecated — use --hours. Lifetime in seconds', parseInt)
    .action(async (proofId: string, opts: { label?: string; hours?: number; maxViews?: number; expiresIn?: number }) => {
      const client = await getClient();
      const hours = opts.hours ?? (opts.expiresIn !== undefined ? Math.max(1, Math.round(opts.expiresIn / 3600)) : 72);
      const payment = await kernelPaymentOf(client, proofId);
      const params = { label: opts.label, expiresInHours: hours, maxViews: opts.maxViews };
      const made = payment ? await client.transaction.shareEvidence(payment, params) : null;
      const share = made ? { ...made.share, url: made.url } : await client.proof.share(proofId, params);

      printOutput(share as Record<string, unknown>);

      if (isJsonMode()) return;
      human('');
      if (share.url) human(`  ${share.url}`);
      else if (share.token) human(`  Token: ${share.token}`);
      human('');
      // The token is shown once. Saying so after the fact is useless, so say it here.
      human('  This token is shown ONCE. Later reads show only its prefix.');
      if (share.expires_at) human(`  Expires ${share.expires_at}.`);
      hint('');
      hint(`Revoke it: certen proof shares revoke ${share.id ?? '<share-id>'}`);
    });

  proof
    .command('open <link>')
    .description('Read a proof someone shared with you (no API key needed)')
    .option('--out <file>', 'Write the bundle to a file instead of printing it. For the evidence of a payment from a kernel account: a new folder for its files')
    .action(async (link: string, opts: { out?: string }) => {
      // NO getApiKey() and no client. This is the one command a counterparty runs, and the endpoint
      // takes no credential precisely because requiring a CERTEN account to verify a CERTEN proof
      // would defeat the purpose. Every other operation on a share existed - create, list, revoke,
      // all for the SENDER - and the person the feature is actually for had nothing.
      //
      // The share URL is accepted as handed over, origin included, so nothing needs configuring:
      // asking someone to strip the token out of a link and then name the gateway it came from is
      // work invented for no reason.
      const shared = await fetchSharedProof(link);
      const payment = sharedEvidenceOf(link, shared);
      if (payment) return openPayment(link, shared, payment, opts.out);
      const decoded = decodeSharedBundle(shared.bundle) ?? shared.bundle;

      if (opts.out) {
        writeFileSync(opts.out, JSON.stringify(decoded, null, 2));
        printOutput({
          proof_id: shared.proof_id, expires_at: shared.expires_at,
          view_count: shared.view_count, written_to: opts.out,
        });
        if (!isJsonMode()) {
          human('');
          human(`  Proof ${shared.proof_id} written to ${opts.out}.`);
          human(`  This link expires ${shared.expires_at}.`);
        }
        return;
      }

      if (isJsonMode()) {
        printOutput({ ...shared } as unknown as Record<string, unknown>);
        return;
      }

      // The bundle is the payload; printing it through the key/value table would render it as one
      // unreadable line.
      human('');
      human(`  Proof ${shared.proof_id}`);
      human(`  Link expires ${shared.expires_at} - viewed ${shared.view_count} time(s).`);
      human('');
      process.stdout.write(`${JSON.stringify(decoded, null, 2)}\n`);
      hint('certen proof open <link> --out proof.json   # keep a copy');
      hint('certen proof verify <link>                  # check the receipt against the block, locally');
    });

  const shares = proof.command('shares').description('Share links this organization has created');

  shares
    .command('list', { isDefault: true })
    .description('List every share link, including revoked and expired ones')
    .action(async () => {
      const client = await getClient();
      const result = await client.proof.shares();
      const all = result.shares ?? [];

      if (all.length === 0) {
        printOutput([]);
        hint('No share links yet. Create one: certen proof share <proof-id>');
        return;
      }

      const now = Date.now();
      printOutput(all.map((share) => ({
        id: share.id ?? '-',
        proof_id: share.proof_id ?? '-',
        label: share.label ?? '-',
        // One column for the answer to "can someone use this right now", rather than three
        // timestamp columns the reader has to combine themselves.
        state: share.revoked_at
          ? 'revoked'
          : share.expires_at && new Date(share.expires_at).getTime() < now ? 'expired' : 'active',
        views: share.view_count ?? 0,
        expires_at: share.expires_at ?? '-',
      })));
    });

  shares
    .command('revoke <shareId>')
    .description('Revoke a share link (the proof itself is untouched)')
    .action(async (shareId: string) => {
      const client = await getClient();
      const result = await client.proof.revokeShare(shareId);
      printOutput(result as Record<string, unknown>);
      if (!isJsonMode()) {
        human(`Share ${shareId} revoked. The token no longer resolves; the proof is unaffected.`);
      }
    });

  registerProofVerify(proof);
  registerProofVerifyIdentity(proof);
}
