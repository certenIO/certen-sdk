import { describe, it, expect, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyZkevFile } from '@certen.io/sdk/verify';
import { ACCOUNT, answerOf, correct, notRun, result, saysOf } from '../../verify/test/helpers/entries.js';

/** `certen proof verify`, `share` and `open` of a payment from a kernel account, whose evidence is files and no proof bundle. Real evidence of 7c69d584. */
const CLI = join(import.meta.dirname, '..', 'dist', 'index.js');
const fx = join(import.meta.dirname, '..', '..', 'verify', 'test', 'fixtures');
const core = readFileSync(join(fx, 'zk', 'bases', 'executed-7c69d584.json'));
/** The first payment on Midnight: its one leg is the whole payment. */
const mn = join(fx, 'mn', 'first-midnight-payment');
const set = JSON.parse(readFileSync(join(mn, 'sets', readdirSync(join(mn, 'sets'))[0]!), 'utf8')) as { entry: string; release: string; bundles: { name: string; sha256: string }[] };
const MN_TX = '1757eece474fedbe7689868e298bf53da1f9dbb34a9a1ea7d42bd7516cd1e17c';
const ref = (sha256: string) => ({ sha256, url: '' });
const MN = { intent_id: '396f863c-879c-4046-8591-3f0405c5f6bd', legs: [{ leg_index: 0, chain_id: 6436001, entry: ref(set.entry), release: ref(set.release), bundles: set.bundles.map((b) => ({ name: b.name, ...ref(b.sha256) })) }] };
const SHA = createHash('sha256').update(core).digest('hex');
const TX = '7c69d584b7598011b67c08617cce132b3d1a228e9b280332a604bb00f4df4aaf';
const ID = '396f863c-879c-4046-8591-3f0405c5f6bd';
const BLOCKS = ['0x32d6f5f28b53aafcc918292f3bd11505a1961d0f43912b229611e8017cbee336', '0xadddd4e2adce18cf7779a3af52a222c6d8064a5c68e8ddc8a620339e16274a85'];
const trust = BLOCKS.flatMap((b) => ['--trusted-block', `84532:${b}`]);

const open: http.Server[] = [];
afterEach(() => { for (const s of open.splice(0)) { s.closeAllConnections(); s.close(); } });
async function gateway(there = true, more: { evidence?: object; tx?: string; scopes?: string; legs?: object[] } = {}) {
  const asked: string[] = [];
  const evidence = more.evidence ?? { intent_id: ID, legs: [], evm_legs: [{ leg_index: 0, chain_id: 84532, core_sha256: SHA, file: { sha256: SHA, url: '' } }] };
  const intent = { intent_id: ID, execution_mode: 'kernel', status: 'completed', accum_tx_hash: more.tx ?? TX, legs: more.legs ?? [{ leg_index: 0 }] };
  const s = http.createServer((q, r) => {
    asked.push(`${q.method} ${q.url} ${q.headers['x-api-key'] || q.headers.authorization ? 'key' : 'none'}`);
    const send = (status: number, body: unknown) => { r.writeHead(status, { 'content-type': 'application/json' }); r.end(Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
    if (more.scopes === 'proof:read' && !q.url!.startsWith('/v1/proof/')) return send(403, { error: 'Insufficient scope. Required: transaction:read or transaction:write', code: 'FORBIDDEN' });
    if (q.url === `/v1/transaction/${ID}` || q.url!.startsWith('/v1/kernel-intents/')) return send(200, intent);
    if (q.url === '/v1/proof/p-old/share') return send(201, { id: 's0', url: 'https://g.example/old' });
    if (/\/[0-9a-f]{64}$/.test(q.url!) && existsSync(join(mn, 'files', q.url!.slice(-64)))) return send(200, readFileSync(join(mn, 'files', q.url!.slice(-64))));
    if (q.url === `/v1/transaction/${ID}/evidence`) return there ? send(200, evidence) : send(404, { error: 'none', code: 'KERNEL_EVIDENCE_NOT_FOUND' });
    if (q.url === `/v1/transaction/${ID}/evidence/share`) return send(201, { share: { id: 's1', intent_id: ID }, url: 'https://g.example/v1/proof/shared/cps_t', warning: '' });
    if (q.url === '/v1/proof/shared/cps_t') return send(200, { proof_id: null, execution_mode: 'kernel', shared: true, expires_at: '2027-01-01T00:00:00Z', view_count: 1, evidence });
    if (q.url!.endsWith(`/${SHA}`)) return send(200, core);
    return send(404, { error: 'none', code: 'NOT_FOUND' });
  });
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  open.push(s);
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, asked };
}
function certen(args: string[], url = 'http://127.0.0.1:1', key: string | undefined = 'ck_live_test') {
  const home = mkdtempSync(join(tmpdir(), 'certen-pay-'));
  const env = { ...process.env, HOME: home, USERPROFILE: home, CERTEN_API_URL: url, CERTEN_API_KEY: key ?? '' };
  return new Promise<{ code: number; out: string; data: any; home: string }>((ok) => {
    execFile(process.execPath, [CLI, ...args], { env, cwd: home, encoding: 'utf8' }, (e, stdout, stderr) => {
      let data; try { data = JSON.parse(stdout.trim()).data; } catch { /* text */ }
      ok({ code: e ? Number(e.code) : 0, out: stdout + stderr, data, home });
    });
  });
}

describe('proof verify of a payment from a kernel account', () => {
  it('the options for a downloaded file say, for an id, a hash or a link, where the file is, and never that it is no such payment', async () => {
    const g = await gateway();
    for (const [target, named] of [[ID, 'id or hash'], [TX, 'id or hash'], [`${g.url}/v1/proof/shared/cps_t`, 'share link']]) {
      for (const more of [['--require', 'proven'], ['--payment', TX]]) {
        const r = await certen(['proof', 'verify', target!, ...more], g.url);
        expect([r.code, r.out.includes(`named by its ${named}`)], r.out).toEqual([2, true]);
        expect(r.out).toMatch(/certen proof open <share link> --out evidence.*evm_legs\[\]\.file.*certen proof verify @<file>/s);
        expect(r.out).not.toContain('this is none');
      }
    }
  }, 120_000);
  it('checks the evidence here, by intent id and by transaction, and exits 0 only when every leg holds', async () => {
    const one = await gateway(true, { evidence: MN, tx: MN_TX });
    const paid = await certen(['proof', 'verify', MN_TX, '--midnight-release', set.release, '--json'], one.url);
    expect([paid.code, paid.data?.overall, paid.data?.leg_count], paid.out).toEqual([0, 'verified', 1]);
    const g = await gateway();
    const full = await certen(['proof', 'verify', ID, ...trust, '--json'], g.url);
    expect([full.code, full.data.overall, full.data.legs[0].outcome]).toEqual([4, 'partial', 'executed']);
    expect(full.data.notes[0]).toMatch(/^Legs 1, 2 and 3 of the 4 legs have no evidence here/);
    const text = await certen(['proof', 'verify', TX, ...trust], g.url);
    expect(text.code).toBe(4);
    expect(text.out).toMatch(/Verdict: PARTIAL[\s\S]*leg 0 on chain 84532 {2}verified {5}it ran, in 0xac7f9e1e/);
    expect([full.data.legs[0].finality_level, /Finality level proven here: 1, the evidence does not prove its blocks final/.test(text.out)]).toEqual([1, true]);
    const bare = await certen(['proof', 'verify', ID], g.url);
    expect(bare.code).toBe(4);
    expect(bare.out).toMatch(/PARTIAL[\s\S]*NOT CHECKED {2}what happened is not established/);
    expect(bare.out).not.toMatch(/Finality level/);
  });

  it('refuses the evidence of another payment that the gateway gives for the hash asked about', async () => {
    const g = await gateway();
    const r = await certen(['proof', 'verify', 'ab'.repeat(32), ...trust, '--json'], g.url);
    expect([r.code, r.data.overall, r.data.legs[0].outcome]).toEqual([1, 'failed', null]);
    expect(r.data.legs[0].reason).toBe(`the evidence is about transaction ${TX}, not about ${'ab'.repeat(32)}`);
    expect((await certen(['proof', 'verify', `acc://${TX}@harbor.acme/kernel`, ...trust, '--json'], g.url)).data.legs[0].state).toBe('verified');
  });

  it('with a key that may only read proofs it still looks for a proof of the transaction, and says what the key lacks when there is none', async () => {
    const g = await gateway(true, { scopes: 'proof:read' });
    const r = await certen(['proof', 'verify', TX, '--json'], g.url);
    expect(g.asked.some((a) => a.includes('/v1/proof/'))).toBe(true);
    expect([r.code === 0, r.out]).toEqual([false, expect.stringContaining('transaction:read')]);
  });

  it('exits 5 while there is no evidence, and 2 for a block that is none', async () => {
    const none = await certen(['proof', 'verify', ID], (await gateway(false)).url);
    expect([none.code, /NO EVIDENCE/.test(none.out)]).toEqual([5, true]);
    expect((await certen(['proof', 'verify', ID, '--trusted-block', '84532:0xabc'], (await gateway()).url)).code).toBe(2);
  });

  it('reads the intent once, by its id and by its transaction', async () => {
    for (const [target, first] of [[ID, `/v1/transaction/${ID}`], [TX, `/v1/kernel-intents/${TX}`]]) {
      const g = await gateway();
      await certen(['proof', 'verify', target!], g.url);
      expect(g.asked.map((a) => a.split(' ')[1])).toEqual([first, `/v1/transaction/${ID}/evidence`, `/v1/transaction/${ID}/evidence/${SHA}`]);
    }
  });

  const file = join(fx, 'zk', 'bases', 'executed-7c69d584.json');
  /** A gateway, and a node of Accumulate that shows these entries. */
  const results = async () => {
    const v = await verifyZkevFile(core, { trustedBlocks: BLOCKS.map((hash) => ({ chainId: '84532', hash: hash as `0x${string}` })) });
    const first = result(v.actionKey, saysOf(v));
    const other = result(v.actionKey, notRun(saysOf(v)));
    const shown = { entries: [first] };
    const node = http.createServer((q, r) => { let raw = ''; q.on('data', (d) => { raw += d; }).on('end', () => { r.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answerOf(shown.entries)(raw))); }); });
    await new Promise<void>((ok) => node.listen(0, '127.0.0.1', ok));
    open.push(node);
    const g = await gateway();
    const where = ['--results-account', ACCOUNT, '--accumulate-rpc', `http://127.0.0.1:${(node.address() as AddressInfo).port}`];
    const ask = (...more: string[]) => certen(['proof', 'verify', TX, ...trust, ...more], g.url);
    return { v, first, other, shown, where, ask };
  };

  it('says whether the outcome was corrected later, and refuses one that was', async () => {
    const { v, first, other, shown, where, ask } = await results();
    // runs over the same entries go side by side: each is a process that checks real proofs
    const [without, same] = await Promise.all([ask(), ask(...where)]);
    expect(without.out).toMatch(/Not known: whether this outcome was corrected later/);
    expect(same.out).toMatch(/verified {5}it ran[\s\S]*says the same outcome \(entry [0-9a-f]{64}\), and no correction of it/);
    shown.entries = [other, correct(other, saysOf(v), true)];
    expect((await ask(...where)).out).toMatch(/verified {5}it ran[\s\S]*This is the outcome that holds now[\s\S]*Corrected once\. Written first: it did not run[\s\S]*a person ruled/);
    shown.entries = [first, correct(first, notRun(saysOf(v)))];
    const [gone, alone, half] = await Promise.all([ask(...where), certen(['proof', 'verify', file, ...trust, ...where], undefined, undefined), ask(...where.slice(2))]);
    expect([gone.code, gone.out]).toEqual([1, expect.stringMatching(/Verdict: FAILED[\s\S]*outcome_corrected: Another outcome holds now[\s\S]*Written first: it ran/)]);
    expect([alone.code, alone.out]).toEqual([1, expect.stringMatching(/^REFUSED\s+Refused: outcome_corrected/)]);
    expect(half.code).toBe(2);
  });

  it('an account that was named and does not answer, or knows nothing of the leg: the check is not made, and nothing passes as verified', async () => {
    const { shown, where, ask } = await results();
    shown.entries = [];
    const empty = await ask(...where, '--json');
    expect([empty.code, empty.data.overall, empty.data.legs[0].state, empty.data.legs[0].reason]).toEqual([4, 'partial', 'not_established', expect.stringMatching(/^no_entry: /)]);
    const dead = [...where.slice(0, 3), 'http://127.0.0.1:1'];
    const none = await ask(...dead, '--json');
    expect([none.code, none.data.legs[0].outcome, none.data.legs[0].reason]).toEqual([4, null, expect.stringMatching(/^standing_not_known: Not known: /)]);
    const off = await certen(['proof', 'verify', file, ...trust, ...dead, '--json'], undefined, undefined);
    expect([off.code, off.data.verdict, off.data.reason]).toEqual([2, 'unverifiable', 'standing_not_known']);
  });

  it('says what the gateway says of a correction: in proof verify and in tx status', async () => {
    const was = { outcome: 'not_executed', reason: 'window_passed', execute_tx: null, block_number: 5, block_hash: '0x05' };
    const g = await gateway(true, { legs: [{ leg_index: 0, chain_id: 84532, ...was, corrections: [{ number: 1, was: { ...was, outcome: 'executed', execute_tx: '0xee' }, replaced_block: { number: 5, hash: '0x04', found_hash: '0x05' }, at: '' }] }] });
    const r = await certen(['proof', 'verify', ID, ...trust, '--json'], g.url);
    expect([r.code, r.data.legs[0].reason]).toEqual([4, expect.stringMatching(/^gateway_says_corrected: The gateway says that the outcome of leg 0 was corrected once\. At first: it ran, in 0xee, block 5\. Now: it did not run/)]);
    expect((await certen(['tx', 'status', ID], g.url)).out).toMatch(/Corrected: The gateway says that the outcome of leg 0 was corrected once/);
  });

  it('checks what is behind a link without a key', async () => {
    const g = await gateway();
    const r = await certen(['proof', 'verify', `${g.url}/v1/proof/shared/cps_t`, ...trust, '--json'], undefined, undefined);
    expect([r.code, r.data.overall, r.data.tx_hash]).toEqual([4, 'partial', TX]);
    expect(g.asked).toEqual(['GET /v1/proof/shared/cps_t none', `GET /v1/proof/shared/cps_t/${SHA} none`]);
  });
});

describe('sharing the evidence of a payment from a kernel account', () => {
  it('makes the link by the intent id, and never asks for a proof', async () => {
    const g = await gateway();
    const r = await certen(['proof', 'share', ID, '--json'], g.url);
    expect([r.code, r.data.url, r.data.id]).toEqual([0, 'https://g.example/v1/proof/shared/cps_t', 's1']);
    expect(g.asked.some((a) => a.includes('/v1/proof/'))).toBe(false);
  });

  it('says by name which scopes the key lacks for evidence, and shares a proof with proof:read alone', async () => {
    const g = await gateway(true, { scopes: 'proof:read' });
    const r = await certen(['proof', 'share', ID], g.url);
    expect([r.code === 0, r.out]).toEqual([false, expect.stringMatching(/proof:read and transaction:read \(or transaction:write\)/)]);
    const old = await certen(['proof', 'share', 'p-old', '--json'], g.url);
    expect([old.code, old.data.url]).toEqual([0, 'https://g.example/old']);
  });

  it('writes the files of a link into a new folder, and never into one that is there', async () => {
    const link = `${(await gateway()).url}/v1/proof/shared/cps_t`;
    const r = await certen(['proof', 'open', link, '--out', 'ev', '--json'], undefined, undefined);
    expect(r.code).toBe(0);
    expect(readFileSync(join(r.home, 'ev', `${SHA}.json`)).equals(core)).toBe(true);
    const again = await certen(['proof', 'open', link, '--out', '.', '--json'], undefined, undefined);
    expect(again.code).not.toBe(0);
    expect(existsSync(join(again.home, `${SHA}.json`))).toBe(false);
  });
});
