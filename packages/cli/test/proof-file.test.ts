import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

/**
 * `certen proof verify` of the evidence FILE of a kernel payment: the answer of `certen-verify` on the same file, with no key and no request. The gateway
 * here says "verified" to everything, and must never be asked.
 */
const PACKAGES = join(import.meta.dirname, '..', '..');
const CLI = join(PACKAGES, 'cli', 'dist', 'index.js');
const TWIN = join(PACKAGES, 'verify', 'dist', 'bin', 'certen-verify.js');
const zk = join(PACKAGES, 'verify', 'test', 'fixtures', 'zk');
const base = (name: string) => readFileSync(join(zk, 'bases', `${name}.json`));
const vectors = JSON.parse(readFileSync(join(zk, 'core-vectors.json'), 'utf8')) as { name: string; trustedBlocks: { chainId: string; hash: string }[] }[];
const trustOf = (name: string) => vectors.find((v) => v.name === name)!.trustedBlocks.flatMap((b) => ['--trusted-block', `${b.chainId}:${b.hash}`]);
const TEST_LIST = ['--release-list', join(zk, 'release-lists', 'test-only-two-releases.json')];

const TX = '7c69d584b7598011b67c08617cce132b3d1a228e9b280332a604bb00f4df4aaf';
const real = base('executed-7c69d584');
const trust = trustOf('executed-7c69d584');
const dir = mkdtempSync(join(tmpdir(), 'certen-file-'));
const save = (name: string, raw: Uint8Array | string) => { writeFileSync(join(dir, name), raw); return name; };
/** The name that the web app gives it. */
const FILE = save(`certen-evidence-${TX.slice(0, 16)}-leg0.json`, real);

/** A file with storage slots, as the outcome worker makes it, and the slot in which the kernel marks that the leg ran. */
const withSlots = gunzipSync(readFileSync(join(PACKAGES, 'verify', 'test', 'fixtures', 'worker', 'executed-cfdc0555-slots.json.gz')));
const SLOTS = save('slots.json', withSlots);
const slotsTrust = ['--trusted-block', '84532:0xbd0799211bb1a888abae2c7249d77f107be54eb4b532da532da5feaf7005e256', '--trusted-block', '84532:0x4e1fab2b496b9c437b67c904f58e070a26c8507abb216cd34f16489d610bc91c'];
const { address: SLOT_OF, slots: [, MARK] } = JSON.parse(withSlots.toString()).additions[0].accounts[1];
const slotIs = (value: string) => ['--expect-slot', `${SLOT_OF}:${MARK}:0x${value.padStart(64, '0')}`];

const asked: string[] = [];
let server: http.Server;
let url = '';
beforeAll(async () => {
  server = http.createServer((q, r) => { asked.push(q.url!); r.writeHead(200, { 'content-type': 'application/json' }).end('{"verified":true,"anchored":true}'); });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.closeAllConnections(); server.close(); });

interface Told { code: number; out: string; err: string }
const run = (program: string, args: string[]) => new Promise<Told>((ok) => {
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, CERTEN_API_URL: url, CERTEN_API_KEY: '' };
  execFile(process.execPath, [program, ...args], { env, cwd: dir, encoding: 'utf8', maxBuffer: 1 << 26 }, (e, out, err) => ok({ code: e ? Number(e.code) : 0, out, err }));
});
const certen = (...args: string[]) => run(CLI, ['proof', 'verify', ...args]);

describe('the evidence file of a kernel payment', () => {
  it.each([
    ['verified', FILE, trust, 0],
    ['not established while nobody vouches for its blocks', FILE, [], 2],
    ['refused, for a changed byte', save('changed.json', real.toString().replace('7c69d584', '7c69d585')), trust, 1],
    ['refused, for a file cut short', save('short.json', real.subarray(0, -1)), trust, 1],
    ['a leg that did not run, with additions', save('not-run.json', base('not-executed-epoch-moved-cfdc0555')), [...trustOf('not-executed-epoch-moved-cfdc0555'), ...TEST_LIST], 0],
    ['the same, where nobody proved the intent', save('not-proven.json', base('not-executed-epoch-moved-80b43429')), [...trustOf('not-executed-epoch-moved-80b43429'), ...TEST_LIST], 4],
    ['an outcome without a proven intent', save('foreign.json', base('executed-verifier-not-in-release-synthetic')), [...trustOf('executed-verifier-not-in-release-synthetic'), ...TEST_LIST], 4],
    ['a requirement that does not hold', FILE, [...trust, '--require', 'finality:3'], 2],
    ['who approved, which this file does not show', FILE, [...trust, '--require', 'authority'], 2],
    ['a storage slot that holds what you expect', SLOTS, [...slotsTrust, ...slotIs('1')], 0],
    ['a storage slot with another value', SLOTS, [...slotsTrust, ...slotIs('2')], 5],
    ['a storage slot that the file does not show', FILE, [...trust, ...slotIs('1')], 5],
  ])('has the verdict, the words and the exit code of certen-verify: %s', async (_, file, more, code) => {
    const [at, bare, twin] = await Promise.all([certen(`@${file}`, ...more), certen(file, ...more), run(TWIN, [file, ...more])]);
    expect(twin.code).toBe(code);
    expect(at).toEqual(twin);
    expect(bare).toEqual(twin);
    if (code !== 1) expect(at.out).toContain('Not shown: who approved.');
    const [mine, its] = await Promise.all([certen(file, ...more, '--json'), run(TWIN, [file, ...more, '--json'])]);
    const { file_sha256, about, ...data } = (JSON.parse(mine.out) as { data: Record<string, unknown> }).data;
    expect(file_sha256).toMatch(/^[0-9a-f]{64}$/);
    if (file === FILE) expect(about).toEqual({ tx: TX, leg_index: 0, chain: '84532', legs: 4 });
    const same = JSON.parse(its.out) as Record<string, unknown>;
    // of a file that is not JSON certen-verify says no more than this
    if (file === 'short.json') expect(data).toMatchObject(same);
    else expect(data).toEqual(same);
    expect([mine.code, its.code]).toEqual([code, code]);
    expect(asked).toEqual([]);
  }, 240_000);

  it('is refused for another payment than the one asked for, and verified for that one', async () => {
    const [right, wrong] = await Promise.all([certen(FILE, ...trust, '--payment', TX), certen(FILE, ...trust, '--payment', 'ab'.repeat(32))]);
    expect((await certen(FILE, ...trust, '--payment', `acc://${TX}@harbor.acme/kernel`)).code).toBe(0);
    expect([right.code, right.out.split('\n')[0]]).toEqual([0, 'VERIFIED']);
    expect([wrong.code, wrong.out.trim()]).toEqual([1, `REFUSED\n  Refused: other_payment. The file is about Accumulate transaction ${TX}, not about ${'ab'.repeat(32)}.`]);
    expect(asked).toEqual([]);
  });

  it('has no answer, exit 3 as in certen-verify, for bad use', async () => {
    const bad = [['--trusted-block', '84532:0x12'], ['--require', 'prooven'], ['--release-list', save('list.json', '{}')], ['--release-list', 'nothing.json'], ['--payment', '12'], ['--govroot', 'ab'], ['--rpc', 'http://127.0.0.1:1']];
    for (let i = 0; i < bad.length; i += 2) await Promise.all(bad.slice(i, i + 2).map(async (more) => {
      const r = await certen(FILE, ...more);
      expect([r.code, r.out], more.join(' ')).toEqual([3, '']);
      expect(r.err).toMatch(/No answer: /);
    }));
    expect(asked).toEqual([]);
  }, 240_000);
});

describe('any other file', () => {
  it('is refused by name when it is neither, whatever it says of itself', async () => {
    const mn = join(PACKAGES, 'verify', 'test', 'fixtures', 'mn', 'first-midnight-payment', 'files', 'eb1a6607ad6fccc9dfbb3280a29836e7c32f006a0752c4aa9d125a8c2d0dd403');
    for (const [file, why] of [[save('x.json', '{"status":"verified","tx":"' + TX + '"}'), /neither the evidence file/], [save('list-of.json', '{"intent_id":"i","legs":[],"evm_legs":[]}'), /list of the evidence files/], [mn, /prove a leg on Midnight/]] as const) {
      const r = await certen(`@${file}`, '--json');
      expect([r.code, (JSON.parse(r.out) as { error: { code: string } }).error.code], file).toEqual([1, 'EVIDENCE_FILE_UNKNOWN']);
      expect(r.out).toMatch(why);
    }
    expect(asked).toEqual([]);
  });
  it('that is not there is named, without a key and without a request', async () => {
    const r = await certen('certen-evidence-nothing.json', '--json');
    expect([r.code, (JSON.parse(r.out) as { error: { code: string } }).error.code]).toEqual([2, 'INVALID_PROOF_TARGET']);
    expect((await certen('@certen-evidence-nothing.json')).code).toBe(2);
    expect(asked).toEqual([]);
  });
  it('that is a proof of before keeps its check and its codes, by a bare path too, and takes no option of the new files', async () => {
    const old = save('old.json', '{"verified":true}');
    const [at, bare] = await Promise.all([certen(`@${old}`, '--json'), certen(old, '--json')]);
    expect([at.code, bare.code]).toEqual([5, 5]);
    expect(JSON.parse(at.out).data.overall).toBe('no_evidence');
    expect(bare.out).toBe(at.out);
    expect((await certen(old, '--payment', TX)).code).toBe(2);
    expect(asked).toEqual([]);
  });
});
