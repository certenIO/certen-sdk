/** The exported function for zkev/1 files, the finality modules behind it, and the program `certen-verify`, which must work without any network. */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';
import { kindRows } from '../src/proof-v2/finality/table.js';
import { CANNOT_JUDGE, RESTS_ON } from '../src/zk/finality.js';
import { RELEASE_LIST_TEXT } from '../src/zk/release-list.js';
import { doorCases } from './helpers/zkev-door-cases.js';
import { canonicalText, fileVectors, once } from './helpers/zkev-files.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const bytes = (p: string): Uint8Array => readFileSync(join(root, p));
const read = (p: string): string => readFileSync(join(root, p), 'utf8');
const typescript = (folder: string): string[] => readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));

describe('the door and the finality modules', async () => {
  for (const c of await doorCases(read, bytes, once)) it(c.name, () => expect(c.got()).toEqual(c.want), 120_000);

  it('carries spec/release-list.json', () => expect(JSON.parse(RELEASE_LIST_TEXT)).toEqual(JSON.parse(read('spec/release-list.json'))));
  it('has words for what every kind rests on', () => expect(Object.keys(RESTS_ON).sort()).toEqual(kindRows().map((r) => r.kind).sort()));

  it('sorts every state that a module can name', () => {
    const modules = 'src/proof-v2/finality';
    const source = typescript(modules).filter((f) => !f.includes('embedded')).map((f) => read(join(modules, f))).join('\n');
    const known = Object.keys(JSON.parse(read('test/fixtures/finality/finality/states.json')).states).filter((s) => source.includes(`'${s}'`));
    const no = ['adiri_incarnation_mismatch', 'assertion_machine_not_finished', 'assertion_not_confirmed', 'assertion_preimage_mismatch', 'assertion_unknown', 'batch_binding_mismatch', 'batch_not_found',
      'batch_outside_sequencing_window', 'batcher_sender_mismatch', 'batcher_tx_not_to_inbox', 'blob_commitment_mismatch', 'channel_incomplete', 'channel_malformed', 'channel_timed_out', 'committee_chain_broken',
      'confirmation_path_unproven', 'confirmed_by_owner_force', 'evidence_pin_mismatch', 'finality_block_header_unreadable', 'finality_block_mismatch', 'finality_block_not_covered', 'finality_bootstrap_invalid',
      'finality_evidence_malformed', 'finality_header_chain_broken', 'finality_link_broken', 'finality_link_invalid', 'finality_network_mismatch', 'finality_participation_insufficient', 'finality_period_gap',
      'finality_pin_mismatch', 'finality_signature_invalid', 'game_blacklisted', 'game_challenger_wins', 'game_not_registered', 'game_not_resolved', 'game_not_respected', 'game_retired', 'game_unrecognised',
      'game_within_finality_delay', 'l1_batch_data_off_l1', 'l1_posted_content_not_found', 'l1_posted_delayed_origin_unproven', 'l1_state_proof_invalid', 'l1_system_paused', 'l1_tx_proof_invalid', 'l2_block_not_canonical', 'level_not_applicable',
      'output_root_mismatch', 'pre_bold_block'];
    // no judgement of one proof ends in these: they speak of the chain of addenda in an old bundle, or of building one. l1_finality_unproven takes the side of the state inside it
    const never = ['committee_shrunk', 'finality_addendum_malformed', 'finality_chain_broken', 'finality_finalized_block_unavailable', 'finality_included_invalid', 'finality_included_unavailable', 'finality_ledger_extension_invalid',
      'finality_pending', 'finality_source_unavailable', 'l1_finality_unproven', 'level_already_present'];
    expect(known.sort()).toEqual([...no, ...never, ...CANNOT_JUDGE].sort());
  });
});

describe('certen-verify', () => {
  // the program as it is published, compiled file by file into a place where it finds the same libraries
  const home = join(root, 'node_modules', '.certen-verify');
  mkdirSync(home, { recursive: true });
  const out = mkdtempSync(join(home, 'run-'));
  afterAll(() => rmSync(out, { recursive: true, force: true }));
  for (const f of typescript('src')) {
    const to = join(out, 'src', f.replace(/\.ts$/, '.js'));
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, ts.transpileModule(read(join('src', f)), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText);
  }
  // every way out of the process ends it, with a code that the program does not have
  const trap = join(out, 'trap.mjs');
  writeFileSync(trap, `
    import net from 'node:net';
    import dns from 'node:dns';
    import dgram from 'node:dgram';
    import child from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    const stop = (what) => () => { process.stderr.write('NETWORK ' + what); process.exit(9); };
    net.Socket.prototype.connect = stop('connect');
    net.Server.prototype.listen = stop('listen');
    dgram.createSocket = stop('udp');
    for (const o of [dns, dns.promises, dns.Resolver.prototype]) for (const k of ['lookup', 'resolve', 'resolve4', 'resolve6']) if (k in o) o[k] = stop('dns');
    for (const k of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) child[k] = stop('process');
    globalThis.fetch = stop('fetch');
    globalThis.WebSocket = class { constructor() { stop('websocket')(); } };
    syncBuiltinESMExports();
  `);
  const node = (...args: string[]) => spawnSync(process.execPath, ['--import', pathToFileURL(trap).href, ...args], { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 1_200_000 });
  const run = (...args: string[]) => node(join(out, 'src', 'bin', 'certen-verify.js'), ...args);
  const file = (name: string, raw: Uint8Array | string): string => {
    writeFileSync(join(out, name), raw);
    return join(out, name);
  };
  const { vectors, bytesOf, listOf } = fileVectors((p) => JSON.parse(read(p)));
  type Vector = (typeof vectors)[number];
  const held = (base: string): Vector => vectors.find((v) => v.base === base && v.expect.verdict === 'verified')!;
  const ask = (v: Vector, ...more: string[]) =>
    run(file('e.json', bytesOf(v)), '--release-list', file('list.json', JSON.stringify(listOf(v))), ...v.trustedBlocks.flatMap((b) => ['--trusted-block', `${b.chainId}:${b.hash}`]), ...more);

  it('the trap springs', () => {
    for (const s of ["fetch('http://127.0.0.1:9')", "import('node:http').then((h) => h.get('http://127.0.0.1:9'))", "import('node:dns').then((d) => d.promises.lookup('localhost'))",
      "import('node:dgram').then((d) => d.createSocket('udp4'))", "import('node:child_process').then((c) => c.execSync('ls'))"]) {
      const r = node('--input-type=module', '-e', s);
      expect([r.status, r.stderr.startsWith('NETWORK')], s + r.stderr).toEqual([9, true]);
    }
  });
  it('a file of zkev/1: what is proven, what is trusted, and the exit code', () => {
    const r = ask(held('executed-7c69d584'));
    expect([r.status, r.stderr]).toEqual([0, '']);
    expect(r.stdout).toMatch(/^VERIFIED\n {2}Leg 0 of Accumulate transaction 0x[0-9a-f]{64} ran on account/);
    for (const s of ['Not shown: who approved', "Trusted: The target chain's consensus", 'Trusted: The release list that you gave']) expect(r.stdout).toContain(s);
  });
  it('a file that the outcome worker made: a real leg on Adiri with the proofs that its two blocks are final', () => {
    // certen-proofs-service pkg/outcome/finality made it on 2026-12-24 from payment 7c69d584 as the chain has it, and rebuilds these bytes in its own test
    const raw = gunzipSync(bytes('test/fixtures/finality/container/adiri-level3-7c69d584.json.gz'));
    expect(createHash('sha256').update(raw).digest('hex')).toBe('d5079301f710a6c500220e02e35e1427c70939206aaa9fb345cb533ef363aab3');
    const whole = JSON.parse(raw.toString('utf8')) as { additions: { kind: string; block: string; level: number; evidence: string }[] };
    const judge = (f: Uint8Array | string, ...more: string[]) => {
      const r = run(file('real.json', f), '--json', '--release-list', join(root, 'spec', 'release-list.json'), ...more);
      expect(r.stderr).toBe('');
      const a = JSON.parse(r.stdout);
      return [r.status, a.verdict, a.reason, a.block, a.blocks.map((b: { number: string; basis: string; level: number }) => [b.number, b.basis, b.level])];
    };
    const both = [['554399', 'finality', 3], ['554398', 'finality', 3]];
    expect(judge(raw)).toEqual([0, 'verified', null, { basis: 'finality', level: 3 }, both]);   // nobody vouches for a block
    expect(judge(raw, '--require', 'finality:3')[0]).toBe(0);
    const [one, two] = whole.additions as [(typeof whole.additions)[number], (typeof whole.additions)[number]];
    const [level, reason] = [{ basis: 'none', level: 1 }, 'block_authentication'];
    expect(judge(canonicalText({ ...whole, additions: [] })).slice(0, 4)).toEqual([2, 'unverifiable', reason, level]);
    for (const kept of [one, two]) expect(judge(canonicalText({ ...whole, additions: [kept] })).slice(0, 4)).toEqual([2, 'unverifiable', reason, level]);
    const broken = `${one.evidence.slice(0, -2)}${one.evidence.endsWith('00') ? '01' : '00'}`;
    for (const x of [[{ ...one, evidence: broken }, two], [{ ...one, evidence: two.evidence }, two], [{ ...one, level: 2 }, two]]) {
      expect(judge(canonicalText({ ...whole, additions: x }))[1]).not.toBe('verified');
    }
  }, 300_000);
  it('the other exit codes', () => {
    const foreign = held('executed-verifier-not-in-release-synthetic');
    const told = ask(foreign);
    expect(told.status).toBe(4);
    expect(told.stdout).toMatch(/^OUTCOME VERIFIED, INTENT NOT SHOWN\n {2}NOT SHOWN: that anyone signed/);
    expect(ask(foreign, '--require', 'proven').status).toBe(2);
    const bare = run(file('e.json', bytesOf(held('executed-7c69d584'))));
    expect([bare.status, bare.stdout.split('\n')[0]]).toEqual([2, 'NOT ESTABLISHED']);
    const bad = ask(vectors.find((v) => v.expect.reason === 'executed_log')!);
    expect([bad.status, bad.stdout.split('\n')[0]]).toEqual([1, 'REFUSED']);
    expect(run(file('e.json', '{"format":')).status).toBe(1);
  });
  it('storage slots that the caller expects: 0 when they are met, 5 when not', () => {
    const f = file('slots.json', gunzipSync(bytes('test/fixtures/worker/executed-cfdc0555-slots.json.gz')));
    const { additions: [{ accounts: [, { address, slots }] }] } = JSON.parse(readFileSync(f, 'utf8'));
    const bare = JSON.parse(run(f, '--json').stdout);
    const trusted = bare.blocks.flatMap((b: { hash: string }) => ['--trusted-block', `84532:${b.hash}`]);
    const expect0 = (value: string, ...more: string[]) => run(f, ...trusted, '--expect-slot', `${address}:${slots[1]}:0x${value.padStart(64, '0')}`, ...more);
    const met = expect0('1');
    expect([met.status, met.stdout.split('\n')[0], met.stdout.includes('As you expect: storage slot')]).toEqual([0, 'VERIFIED', true]);
    const not = expect0('2');
    expect([not.status, not.stdout.split('\n')[0], not.stdout.includes('NOT as you expect: storage slot')]).toEqual([5, 'OUTCOME VERIFIED, BUT NOT THE STATE THAT YOU EXPECT', true]);
    expect(run(f, '--expect-slot', `${address}:${slots[1]}:0x${'1'.padStart(64, '0')}`).status).toBe(2); // not verified, so nothing is said of the slot
    for (const x of ['', `${address}:${slots[1]}`, `${address}:${slots[1]}:1`, `${address}:${slots[1]}:${slots[1]}:x`]) expect([run(f, '--expect-slot', x).status, x]).toEqual([3, x]);
  }, 300_000);
  it('--json gives the whole answer', () => {
    const r = JSON.parse(ask(held('not-executed-window-cfdc0555'), '--json').stdout);
    expect([r.verdict, r.outcome.status, r.approvers, r.summary.length > 3]).toEqual(['verified', 'not_executed', 'not_shown', true]);
  });
  it('a segment file beside the evidence', () => {
    // no file with segments that verifies is at hand. This one has a step too few in a segment, which shows only to who reads the segment
    const v = vectors.find((x) => x.name === 'executed-cfdc0555/segment-of-99-steps')!;
    const whole = JSON.parse(Buffer.from(bytesOf(v)).toString('latin1'));
    const without = { ...v, name: 'without', raw: JSON.stringify({ ...whole, segments: [] }) } as Vector;
    expect(ask(without).stdout).toContain('segment_missing');
    const beside = whole.segments.flatMap((s: string, i: number) => ['--segment', file(`s${i}.bin`, Buffer.from(s.slice(2), 'hex'))]);
    expect(ask(without, ...beside).stdout).toContain('Refused: step_cut');
  });
  it('no answer: bad use', () => {
    const e = file('e.json', bytesOf(held('executed-7c69d584')));
    for (const a of [[], [e, e], [join(out, 'nothing.json')], [e, '--what'], [e, '--trusted-block'], [e, '--trusted-block', '84532:0x12'], [e, '--require', 'prooven'], [e, '--release-list', file('l.json', '{}')]]) {
      const r = run(...a);
      expect([r.status, r.stdout], a.join(' ')).toEqual([3, '']);
      expect(r.stderr).toMatch(/^No answer: /);
    }
    const help = run('--help');
    expect([help.status, help.stdout.startsWith('certen-verify FILE')]).toEqual([0, true]);
  });
  it('a file of before the kernels', () => {
    const live = 'test/fixtures/live21-base-sepolia/';
    const doc = gunzipSync(bytes(live + 'portable.json.gz')).toString('utf8');
    const bundle = JSON.parse(read(live + 'bundle.json'));
    const tell = (x: unknown, ...more: string[]): [number | null, string | undefined, string] => {
      const r = run(file('old.json', typeof x === 'string' ? x : JSON.stringify(x)), ...more);
      expect(r.stderr).toBe('');
      return [r.status, r.stdout.split('\n')[0], r.stdout];
    };
    // the bundle with the document in it, as the gateway's clients save it: the execution in the bundle is what the finality section speaks of
    for (const whole of [{ ...bundle, proof_v2: JSON.parse(doc) }, { bundle: { ...bundle, proof_v2: JSON.parse(doc) } }]) {
      const [exit, word, text] = tell(whole);
      expect([exit, word]).toEqual([0, 'VERIFIED']);
      expect(text).toMatch(/Proven here: S1, .*S7\(l1_posted\)/);
      expect(text).toContain("Trusted: Accumulate's own validators");
    }
    // each half alone shows less, and it says so
    expect(tell(doc).slice(0, 2)).toEqual([2, 'NOT ESTABLISHED']);
    expect(tell(bundle)[2]).toContain('carries no document that can be checked');
    expect(tell(bundle).slice(0, 2)).toEqual([2, 'NOT ESTABLISHED']);
    const odd = { ...bundle, proof_v2: JSON.parse(doc), proof_components: { ...bundle.proof_components, '5_execution_proof': { ...bundle.proof_components['5_execution_proof'], tx_inclusion_proof: 7 } } };
    expect(tell(odd).slice(0, 2)).toEqual([2, 'NOT ESTABLISHED']);
    const changed = JSON.parse(doc);
    changed.evidence.txHash = '00'.repeat(32);
    expect(tell(changed).slice(0, 2)).toEqual([1, 'REFUSED']);
    expect(run(file('old.json', doc), '--require', 'proven').status).toBe(3);
    expect(JSON.parse(tell({ ...bundle, proof_v2: JSON.parse(doc) }, '--json')[2]).overall).toBe('verified');
    // a state that the walk throws refuses the document, by name, as Go does: here a signature that does not sign what its entry holds
    const forged = tell(read('test/fixtures/s3/xpartition3b/roles-initiator-signature-altered.json'));
    expect(forged.slice(0, 2)).toEqual([1, 'REFUSED']);
    expect(forged[2]).toContain('g1_signature_invalid');
    // eight runs of the whole program, one after the other: on a loaded machine they take minutes, so no clock of the runner decides this test
  }, 1_800_000);   // long under load (212 s seen), never endless: a hung child fails here, not after the runner's 6 hours
});
