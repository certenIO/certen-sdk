/**
 * `certen kernel build` and `certen kernel review`. The node is an in-process JSON-RPC fake (the CLI runs as an async child process);
 * FICTIONAL kernels and verifiers, no release is real.
 */
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { existsSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildKernelIntent, kernelIntentToJson } from '@certen.io/sdk';
import { AT, World, hashOf } from '../../sdk/test/helpers/kernel-world.js';
import { MOVING, Moving, PAIRS, RELEASE, STRANGER, ran } from '../../sdk/test/helpers/kernel-moving.js';
import { askBeforeVoids } from '../src/kernel-plan.js';
import { certen, envelope, newHome, readKeyFile } from './helpers/run-cli.js';

const SEPOLIA = 11155111;
const K1 = '0x' + '1a'.repeat(20);
const EPOCH = '0x' + 'e0'.repeat(32);
const VERIFIER = '0x' + 'c2'.repeat(20);
const VERIFIER_CODE = '0x' + 'd2'.repeat(32);
const NOW = Math.floor(Date.now() / 1000);

async function node(opts: { chainId?: number; code?: string } = {}) {
  const asked: string[] = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const { method, id } = JSON.parse(raw);
    asked.push(method);
    const result = method === 'eth_chainId' ? '0x' + (opts.chainId ?? SEPOLIA).toString(16) : method === 'eth_getCode' ? (opts.code ?? '0x6080') : method === 'eth_call' ? EPOCH : null;
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { asked, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}

let close: (() => void) | undefined;
afterEach(() => { close?.(); close = undefined; });

function files(home: string, spec: unknown, release?: unknown) {
  writeFileSync(join(home, 'spec.json'), JSON.stringify(spec));
  if (release) writeFileSync(join(home, 'release.json'), JSON.stringify(release));
}
const release = { kernelCreationHash: '0x' + 'aa'.repeat(32), chains: { [SEPOLIA]: { verifiers: [{ address: VERIFIER, codeHash: VERIFIER_CODE, name: 'A' }] } } };

describe('certen kernel build', () => {
  it('builds a payment, reads code and epoch from the node, prints findings and the intent, and writes it', async () => {
    const n = await node(); close = n.close;
    const home = newHome();
    files(home, { principalOrControlUrl: 'acc://harbor.acme/intents', legs: [{ chainId: SEPOLIA, kernel: K1, calls: [{ target: '0x' + '77'.repeat(20), value: '1000' }] }] }, release);
    const r = await certen(['--json', 'kernel', 'build', '--spec', 'spec.json', '--rpc', `${SEPOLIA}=${n.url}`, '--release', 'release.json', '--out', 'intent.json'], { home });
    expect(r.code, r.stderr).toBe(0);
    const env = envelope(r);
    expect(env.ok).toBe(true);
    expect(env.data!.findings).toEqual([]);
    expect(env.data!.intent.header).toEqual({ principal: 'acc://harbor.acme/intents', memo: 'CERTEN_KERNEL_V1' });
    expect(env.data!.intent.legs[0].epoch).toBe(EPOCH);
    expect(n.asked).toEqual(['eth_chainId', 'eth_getCode', 'eth_call']);
    expect(JSON.parse(readFileSync(join(home, 'intent.json'), 'utf8')).items).toEqual(env.data!.intent.items);

    // and the written intent reviews clean, then refuses once its window is over
    const ok = await certen(['--json', 'kernel', 'review', 'intent.json', '--release', 'release.json'], { home });
    expect(ok.code, ok.stderr).toBe(0);
    const late = await certen(['--json', 'kernel', 'review', 'intent.json', '--release', 'release.json', '--now', String(NOW + 3 * 86400)], { home });
    expect(late.code).toBe(1);
    expect(envelope(late).error).toMatchObject({ code: 'KERNEL_REVIEW_REFUSED' });
  });
  it('refuses an undeployed kernel', async () => {
    const n = await node({ code: '0x' }); close = n.close;
    const home = newHome();
    files(home, { principalOrControlUrl: 'acc://harbor.acme/intents', legs: [{ chainId: SEPOLIA, kernel: K1, calls: [{ target: '0x' + '77'.repeat(20) }] }] });
    const r = await certen(['--json', 'kernel', 'build', '--spec', 'spec.json', '--rpc', `${SEPOLIA}=${n.url}`], { home });
    expect(r.code).toBe(1);
    expect(envelope(r).error).toMatchObject({ code: 'KERNEL_NOT_DEPLOYED' });
  });
  it('refuses a control intent without a release list, and prints no intent', async () => {
    const n = await node(); close = n.close;
    const home = newHome();
    files(home, { principalOrControlUrl: 'acc://harbor.acme/control', legs: [{ chainId: SEPOLIA, kernel: K1, ops: [{ kind: 'add', addr: VERIFIER, codeHash: VERIFIER_CODE }] }] });
    const r = await certen(['--json', 'kernel', 'build', '--spec', 'spec.json', '--rpc', `${SEPOLIA}=${n.url}`], { home });
    expect(r.code).toBe(1);
    const e = envelope(r);
    expect(e.error).toMatchObject({ code: 'KERNEL_REVIEW_REFUSED' });
    expect(e.error!.details.findings.map((f: { rule: string; level: string }) => `${f.rule}:${f.level}`)).toEqual(['release_list_missing:refuse', 'control_change:warn']);
  });
  it('reads a Midnight kernel from the indexer that is named, and refuses one that obeys another account', async () => {
    const s = JSON.parse(readFileSync(new URL('../../sdk/test/fixtures/kernel/midnight-states.json', import.meta.url), 'utf8')).preview;
    const server = http.createServer(async (req, res) => {
      let raw = '';
      for await (const c of req) raw += c;
      res.end(JSON.stringify({ data: raw.includes('contract(') ? { contract: { state: s.state } } : { block: { height: s.height, hash: s.blockHash, timestamp: Date.now() } } }));
    });
    await new Promise<void>((r) => { server.listen(0, '127.0.0.1', r); });
    close = () => server.close();
    const home = newHome();
    files(home, { principalOrControlUrl: 'acc://harbor.acme/kernel', legs: [{ chainId: s.network, kernel: s.kernel, payment: { to: '77'.repeat(32), amount: '1' } }] });
    const build = ['--json', 'kernel', 'build', '--spec', 'spec.json'];
    const r = await certen([...build, '--midnight-indexer', `${s.network}=http://127.0.0.1:${(server.address() as AddressInfo).port}`], { home });
    expect(r.code).toBe(1);
    expect(envelope(r).error).toMatchObject({ code: 'KERNEL_BUILD_INVALID', message: expect.stringContaining('does not obey acc://harbor.acme/kernel') });
    expect(envelope(await certen(build, { home })).error).toMatchObject({ code: 'KERNEL_EPOCH_UNREADABLE' });
    expect((await certen([...build, '--midnight-indexer', 'x'], { home })).code).toBe(2);
    const env = { CERTEN_ALLOW_ANY_CHAIN: '1' };
    const register = ['--json', 'kernel', 'register', '--chain', 'midnight-preview', '--key-page', 'acc://harbor.acme/book/1', '--sign-with', 'me', '--kernel'];
    expect(envelope(await certen([...register, K1], { home, env })).error).toMatchObject({ code: 'INVALID_ARGUMENT', message: expect.stringContaining('64 hex') });
    expect(envelope(await certen([...register, s.kernel], { home, env })).error).toMatchObject({ code: 'INVALID_ARGUMENT', message: expect.stringContaining('--control') });
  });
  it('refuses a node on another chain', async () => {
    const n = await node({ chainId: 1 }); close = n.close;
    const home = newHome();
    files(home, { principalOrControlUrl: 'acc://harbor.acme/intents', legs: [{ chainId: SEPOLIA, kernel: K1, calls: [{ target: '0x' + '77'.repeat(20) }] }] });
    const r = await certen(['--json', 'kernel', 'build', '--spec', 'spec.json', '--rpc', `${SEPOLIA}=${n.url}`], { home });
    expect(r.code).toBe(1);
    expect(envelope(r).error).toMatchObject({ code: 'KERNEL_EPOCH_UNREADABLE' });
  });
});

describe('certen kernel build --window', () => {
  let w: Moving, home: string;
  beforeEach(async () => { w = await new Moving().start(); home = newHome(); writeFileSync(join(home, 'release.json'), JSON.stringify(RELEASE)); });
  afterEach(() => { w.stop(); });
  const legs = (more: object = {}) => [{ chainId: MOVING.chainId, kernel: MOVING.kernel, ops: [PAIRS.A2, PAIRS.C2].map((x) => ({ kind: 'add', addr: x.address, codeHash: x.codeHash })), ...more }];
  const build = async (spec: object, ...more: string[]) => {
    writeFileSync(join(home, 'spec.json'), JSON.stringify({ principalOrControlUrl: MOVING.control, legs: legs(), ...spec }));
    return certen(['--json', 'kernel', 'build', '--spec', 'spec.json', '--rpc', `84532=${w.url}`, '--accumulate-rpc', w.url, '--release', 'release.json', ...more], { home });
  };
  const hours = (r: Awaited<ReturnType<typeof build>>) => (Number(envelope(r).data!.intent.legs[0].notAfter) - Date.now() / 1000) / 3600;
  it('gives just under seven days, a shorter one as named, and 24 hours without it, which it says', async () => {
    const long = await build({}, '--window', '7d'), usual = await build({}), short = await build({ windowSeconds: 600_000 }, '--window', '36h');
    expect([long.code, usual.code, short.code], long.stdout + long.stderr).toEqual([0, 0, 0]);
    expect(hours(long)).toBeGreaterThan(166.9); expect(hours(long)).toBeLessThanOrEqual(167);
    expect(hours(usual)).toBeCloseTo(24, 1); expect(hours(short)).toBeCloseTo(36, 1);
    expect(usual.stderr).toMatch(/--window 7d/); expect(long.stderr).not.toMatch(/--window 7d/);
  }, 90_000);
  it('refuses more than seven days, no time at all, and two ends', async () => {
    for (const [spec, window] of [[{}, '8d'], [{}, 'soon'], [{ notAfter: 1_900_000_000 }, '7d'], [{ legs: legs({ notAfter: 1_900_000_000 }) }, '7d']] as const) {
      const r = await build(spec, '--window', window);
      expect([r.code, envelope(r).error!.code]).toEqual([2, 'INVALID_ARGUMENT']);
    }
  }, 90_000);
});

describe('certen kernel review', () => {
  it('refuses an entry whose items do not match its index', async () => {
    const home = newHome();
    writeFileSync(join(home, 'bad.json'), JSON.stringify({ account: 'acc://harbor.acme/intents', items: ['0x00'] }));
    const r = await certen(['--json', 'kernel', 'review', 'bad.json'], { home });
    expect(r.code).toBe(1);
    expect(envelope(r).error!.details.findings[0]).toMatchObject({ rule: 'index_rules', level: 'refuse' });
  });
});

describe('certen kernel create and separate-control', () => {
  const ADI = 'acc://harbor.acme';
  const env = { CERTEN_API_KEY: 'ck_test_fictional' };
  /** A home with these local keys, and an Accumulate whose payment page holds the key `me`. */
  async function start(...names: string[]) {
    const home = newHome();
    const key: Record<string, string> = {};
    for (const name of ['me', ...names]) {
      const made = await certen(['--json', 'keys', 'generate', '--name', name, '--no-passphrase'], { home });
      expect(made.code, made.stderr).toBe(0);
      key[name] = readKeyFile(home, name).publicKey as string;
    }
    const world = new World({ publicKey: key.me });
    await world.start();
    close = () => { expect(world.gatewayNodeAsked).toBe(0); world.stop(); };
    /** With the person's own node named; `run` says yes in advance, `look` does not. */
    const look = (args: string[]) => certen(['--json', 'kernel', ...args, '--accumulate-rpc', `${world.url}/acc`], { home, apiUrl: world.url, env });
    return { home, key, world, look, run: (args: string[]) => look([...args, '--yes']) };
  }
  const create = ['create', 'i1', '--chain', 'base-sepolia', '--sign-with', 'me', '--no-register'];
  const control = ['--control-sign-with', 'c1', '--control-key', 'c2'];
  const ORDER = ['createKeyBook control-book', 'updateKeyPage control-book/1', 'createDataAccount kernel', 'createDataAccount control', 'writeData kernel', 'writeData control', 'order base-sepolia'];

  it('makes the control key book and the data accounts, orders the contract and gives its address; again without control keys, nothing is signed', async () => {
    const { world: g, run } = await start('c1', 'c2');
    const r = await run([...create, ...control]);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(envelope(r).data!.kernels).toMatchObject([{ chain: 'base-sepolia', state: 'deployed', address: AT, account: `${ADI}/kernel`, control: `${ADI}/control`, registered: false }]);
    expect(g.log).toEqual(ORDER);
    expect(g.accounts[`${ADI}/control`].authorities).toEqual([{ url: `${ADI}/control-book` }]);
    const signed = g.signatures;
    expect((await run(create)).code).toBe(0);
    expect(g.signatures).toBe(signed);
  }, 120_000);
  it.each([
    ['create', () => [...create, ...control], ['Sign this', 'create the key book acc://harbor.acme/control-book', '1 of 2 must sign']],
    ['separate-control', () => ['separate-control', 'i1', '--sign-with', 'me', ...control], ['remove acc://harbor.acme/book from the authorities of acc://harbor.acme/control']],
    ['own-authority', () => ['own-authority', 'i1', '--account', 'plain', '--sign-with', 'me'], ['add acc://harbor.acme/book as an authority of acc://harbor.acme/plain']],
  ])('%s shows what it will sign and who holds the accounts afterwards, and signs nothing without --yes', async (_name, args, words) => {
    const { world: g, look, key } = await start('c1', 'c2');
    if (_name === 'separate-control') g.oneBook();
    g.accounts[`${ADI}/plain`] = { type: 'dataAccount', url: `${ADI}/plain` };
    const r = await look(args());
    const e = envelope(r).error!;
    expect([r.code, e.code, g.signatures, g.pending.size, g.log]).toEqual([2, 'CONFIRMATION_REQUIRED', 0, 0, []]);
    expect(e.details.plan).toMatchObject({ identity: ADI, node: new URL(g.url).host, keys: expect.arrayContaining([{ page: `${ADI}/book/1`, publicKeys: [key.me] }]) });
    expect(e.details.plan.accounts.length).toBeGreaterThan(0);
    for (const w of [...words.filter((x) => x !== 'Sign this'), 'This will be signed for acc://harbor.acme', 'Who holds each account afterwards:', key.me!]) expect(r.stderr).toContain(w);
  }, 120_000);
  it('the whole text of what is shown, word for word: who will hold each account, and what waits for another book', async () => {
    const { world: g, look, key, run } = await start('c1', 'c2');
    g.book('acc://bank.acme/policy', 1, '31'.repeat(32));
    g.accounts[ADI].authorities.push({ url: 'acc://bank.acme/policy' });
    const [me, h1, h2] = [key.me!, key.c1!, key.c2!].map(hashOf);
    const shown = async () => (await look([...create, ...control])).stderr.split('\n').map((l) => l.slice(2)).filter((l) => l.trim() !== '');
    const text = (first: string[], keys: string[]) => [
      `This will be signed for ${ADI} (read from the Accumulate node ${new URL(g.url).host}):`,
      `  1. create the key book ${ADI}/control-book, its first key ${h1}`, ...first, '     runs only after the holders of acc://bank.acme/policy have signed it too',
      `  2. add the key ${h2}`, `     signed by ${ADI}/control-book/1`,
      `  3. create the data account ${ADI}/kernel, held by ${ADI}/book`, `     signed by ${ADI}/book/1`, '     runs only after the holders of acc://bank.acme/policy have signed it too',
      `  4. create the data account ${ADI}/control, held by ${ADI}/control-book`, `     signed by ${ADI}/book/1 and ${ADI}/control-book/1`, '     runs only after the holders of acc://bank.acme/policy have signed it too',
      `  5. write the first entry of ${ADI}/kernel`, `     signed by ${ADI}/book/1`,
      `  6. write the first entry of ${ADI}/control`, `     signed by ${ADI}/control-book/1`,
      'With these keys:', ...keys,
      'Who holds each account afterwards:',
      `  ${ADI}/kernel`, `    ${ADI}/book`, `      page 1, 1 of 1 must sign: key hash ${me}`,
      `  ${ADI}/control`, `    ${ADI}/control-book`, `      page 1, 1 of 2 must sign: key hash ${h1}, key hash ${h2}`,
      "None of these keys is one of CERTEN's sponsor, by the list that the gateway gives.", expect.stringMatching(/^A kernel account cannot be recovered; there is no administrator, .*after an update of Accumulate that none of them reads\. If too many control keys are lost, .*move the funds to a new account while payments still run\. If too many payment keys/),
    ];
    const keys = [`  ${ADI}/book/1: ${key.me}`, `  ${ADI}/control-book/1: ${key.c1}`];
    expect((await shown()).slice(0, 28)).toEqual(text([`     signed by ${ADI}/book/1`], keys));
    expect(envelope(await run([...create, ...control, '--timeout', '0.02'])).error!.code).toBe('KERNEL_SETUP_WAITING');
    const [hash] = [...g.pending.keys()];
    expect((await shown()).slice(0, 29)).toEqual(text(['     nothing more to sign here', `     on Accumulate already, in transaction ${hash}: no second one is made`], keys));
  }, 120_000);
  it('register shows the text it will sign, and signs it only with --yes', async () => {
    const { world: g, home } = await start();
    g.kernels.push({ chain: 'base-sepolia', chain_id: 84532, state: 'deployed', address: AT });
    const register = ['--json', 'kernel', 'register', '--chain', 'base-sepolia', '--kernel', AT, '--key-page', `${ADI}/book/1`, '--sign-with', 'me'];
    const r = await certen(register, { home, apiUrl: g.url, env });
    expect([r.code, envelope(r).error!.code, g.log]).toEqual([2, 'CONFIRMATION_REQUIRED', []]);
    expect([r.stderr, envelope(r).error!.details.text]).toEqual([expect.stringContaining('CERTEN: pay for this kernel account'), expect.stringContaining(`kernel: ${AT}`)]);
    expect((await certen([...register, '--yes'], { home, apiUrl: g.url, env })).code).toBe(0);
    expect(g.log).toEqual(['register']);
  }, 60_000);
  it('without control keys: stops by name, says why there are two books, and signs nothing', async () => {
    const { world: g, run } = await start();
    const r = await run(create);
    expect([r.code, envelope(r).error!.code, g.signatures]).toEqual([1, 'KERNEL_CONTROL_KEYS_MISSING', 0]);
    expect(envelope(r).error!.message).toContain('whoever can pay must not be able to take the account');
    expect(envelope(r).error!.next).toBe('certen keys generate --name control-1');
  }, 60_000);
  it('one key for both books, 2 of 2, and a key that is not there are refused before anything is signed', async () => {
    const { world: g, run, key } = await start('c1', 'c2');
    const code = async (...more: string[]) => envelope(await run([...create, ...more])).error!.code;
    expect(await code('--control-sign-with', 'c1', '--control-key', key.me!)).toBe('KERNEL_CONTROL_KEY_SHARED');
    expect(await code('--control-sign-with', 'c1', '--control-sign-with', 'c2', '--control-threshold', '2')).toBe('KERNEL_CONTROL_KEYS_TOO_FEW');
    expect(await code('--control-sign-with', 'c1', '--control-key', 'c1')).toBe('KERNEL_CONTROL_KEYS_TOO_FEW');
    expect(await code('--control-key', 'c1', '--control-key', 'c2')).toBe('KERNEL_CONTROL_SIGNERS_MISSING');
    expect(await code(...control, '--control-threshold', 'x')).toBe('INVALID_ARGUMENT');
    expect(await code('--control-sign-with', 'nobody')).not.toBe('KERNEL_CONTROL_KEYS_MISSING');
    expect([g.signatures, g.log]).toEqual([0, []]);
  }, 120_000);
  it('separate-control gives an account set up under one book its own control book, and says so when it has one', async () => {
    const { world: g, run } = await start('c1', 'c2');
    g.oneBook();
    const refused = envelope(await run([...create, ...control])).error!;
    expect([refused.code, refused.next]).toEqual(['KERNEL_CONTROL_BOOK_SHARED', 'certen kernel separate-control --help']);
    const separate = ['separate-control', 'i1', '--sign-with', 'me'];
    const r = await run([...separate, ...control]);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(envelope(r).data).toMatchObject({ control: `${ADI}/control`, book: `${ADI}/control-book`, state: 'separated', removed: [`${ADI}/book`] });
    expect(g.accounts[`${ADI}/control`].authorities).toEqual([{ url: `${ADI}/control-book` }]);
    expect(envelope(await run(separate)).data).toMatchObject({ state: 'already' });
  }, 120_000);
  it('kernel own-authority gives an account that inherits a list of its own, with the same books, and says so when it has one', async () => {
    const { world: g, run, key } = await start('c1');
    g.accounts[`${ADI}/kernel`] = { type: 'dataAccount', url: `${ADI}/kernel` };
    g.accounts[ADI].authorities.push({ url: 'acc://bank.acme/policy' });
    g.book('acc://bank.acme/policy', 1, key.c1!);
    const own = ['own-authority', 'i1', '--account', 'kernel', '--sign-with', 'me'];
    const refused = envelope(await run(own)).error!;
    expect([refused.code, g.signatures]).toEqual(['KERNEL_AUTHORITY_SIGNERS_MISSING', 0]);
    const r = await run([...own, '--also-sign-with', 'c1']);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(envelope(r).data).toMatchObject({ account: `${ADI}/kernel`, state: 'given', books: [`${ADI}/book`, 'acc://bank.acme/policy'], followed: ADI });
    expect(envelope(await run(own)).data).toMatchObject({ state: 'already' });
    expect(g.signatures).toBe(2);
  }, 120_000);
  describe('send: a change of who controls the account', () => {
    const NONE_LOST = { as_of: 'x', chain_id: 84532, kernel: K1, payments: [], message: 'm' };
    const file = async (home: string, over: object = {}) => {
      const evm = { getCode: async () => '0x6080', call: async () => EPOCH };
      const intent = await buildKernelIntent({ principalOrControlUrl: `${ADI}/control`, evm, legs: [{ chainId: 84532, kernel: K1, ops: [{ kind: 'add', addr: VERIFIER, codeHash: VERIFIER_CODE }], salt: '0x' + '01'.repeat(32) }], ...over } as any);
      writeFileSync(join(home, 'intent.json'), JSON.stringify(kernelIntentToJson(intent)));
      writeFileSync(join(home, 'release.json'), JSON.stringify({ kernelCreationHash: '0x' + 'aa'.repeat(32), chains: { 84532: { verifiers: [{ address: VERIFIER, codeHash: VERIFIER_CODE, name: 'A', partition: 'BVN1' }] } } }));
      writeFileSync(join(home, 'other.json'), JSON.stringify({ kernelCreationHash: '0x' + 'aa'.repeat(32), chains: { 84532: { verifiers: [{ address: `0x${'ee'.repeat(20)}`, codeHash: `0x${'ef'.repeat(32)}`, name: 'another' }] } } }));
    };
    const send = ['send', 'intent.json', '--key-page', `${ADI}/book/1`, '--sign-with', 'me'];
    const list = ['--release', 'release.json'];
    it('shows the changes in plain words, signs nothing without --yes, and signs and sends with it', async () => {
      const { world: g, look, run, home } = await start();
      g.oneBook();
      g.voids = NONE_LOST;
      await file(home);
      const r = await look([...send, ...list]);
      const e = envelope(r).error!;
      expect([r.code, e.code, g.signatures, g.log]).toEqual([2, 'CONFIRMATION_REQUIRED', 0, []]);
      for (const w of [`on base-sepolia (chain 84532), who can move what kernel account ${K1} holds is changed, not after`, `add verifier ${VERIFIER} (A)`, `It is held by ${ADI}/book`]) {
        expect(r.stderr).toContain(w);
        expect(e.details.text).toContain(w);
      }
      const done = await run([...send, ...list]);
      expect(done.code, done.stdout + done.stderr).toBe(0);
      expect(envelope(done).data).toMatchObject({ account: `${ADI}/control`, signedBy: 'principal', changes: expect.arrayContaining([`  add verifier ${VERIFIER} (A) (code ${VERIFIER_CODE})`]) });
      expect([g.signatures, g.log]).toEqual([1, ['writeData control']]);
    }, 60_000);
    it('refuses a verifier for another partition, whatever the context file says, and one without a partition', async () => {
      const { world: g, run, home } = await start();
      g.oneBook();
      await file(home);
      g.partition = 'BVN3';
      writeFileSync(join(home, 'context.json'), JSON.stringify({ partition: 'BVN1' }));
      const e = envelope(await run([...send, ...list, '--context', 'context.json'])).error!;
      expect([e.code, e.details.findings.map((f: { rule: string }) => f.rule), g.signatures]).toEqual(['KERNEL_REVIEW_REFUSED', ['control_change', 'payment_partition_unknown', 'verifier_partition'], 0]);
      g.partition = 'BVN1';
      writeFileSync(join(home, 'silent.json'), JSON.stringify({ kernelCreationHash: '0x' + 'aa'.repeat(32), chains: { 84532: { verifiers: [{ address: VERIFIER, codeHash: VERIFIER_CODE, name: 'A' }] } } }));
      expect(envelope(await run([...send, '--release', 'silent.json'])).error!.details.findings.map((f: { rule: string }) => f.rule)).toEqual(['control_change', 'payment_partition_unknown', 'verifier_partition_unknown']);
      expect(g.log).toEqual([]);
    }, 90_000);
    it('reads the partition for a removal too: a half beside a pair for another partition does not stay', async () => {
      const { world: g, run, home } = await start();
      g.oneBook();
      const row = (n: string, role: string, partition: string) => ({ address: '0x' + n.repeat(20), codeHash: '0x' + n.repeat(32), name: n, role, anchor: '0x' + (partition === 'BVN1' ? 'e1' : 'e9').repeat(20), partition });
      const verifiers = [row('a9', 'payments', 'BVN2'), row('c9', 'control', 'BVN2'), row('a1', 'payments', 'BVN1'), { address: VERIFIER, codeHash: VERIFIER_CODE, name: 'V1' }];
      await file(home, { legs: [{ chainId: 84532, kernel: K1, ops: [{ kind: 'remove', addr: VERIFIER }], salt: '0x' + '01'.repeat(32) }] });
      writeFileSync(join(home, 'release.json'), JSON.stringify({ kernelCreationHash: '0x' + 'aa'.repeat(32), chains: { 84532: { verifiers } } }));
      // The file says the other partition; what the node says goes before it.
      writeFileSync(join(home, 'context.json'), JSON.stringify({ partition: 'BVN2', currentVerifiers: { [`84532:${K1.toLowerCase()}`]: verifiers.map((v) => v.address) } }));
      g.partition = 'BVN1';
      const e = envelope(await run([...send, ...list, '--context', 'context.json'])).error!;
      expect([e.code, e.details?.findings?.map((f: { rule: string }) => f.rule), g.signatures]).toEqual(['KERNEL_REVIEW_REFUSED', ['control_change', 'control_pair_incomplete'], 0]);
    }, 60_000);
    it('where CERTEN does not say what is lost, a person is asked, and --yes alone signs nothing', async () => {
      const { world: g, run, home } = await start();
      g.oneBook();
      await file(home);
      for (const voids of [null, { as_of: 'x', chain_id: 84532, kernel: K1, unread: true, message: 'm' }, { ...NONE_LOST, kernel: '0x' + '44'.repeat(20) }]) {
        g.voids = voids;
        const r = await run([...send, ...list]);
        const e = envelope(r).error!;
        expect([r.code, e.code, g.signatures], r.stdout).toEqual([2, 'KERNEL_VOIDS_UNKNOWN', 0]);
        expect(e.message).toMatch(/--accept-unlisted-voids/);
        expect(JSON.stringify(e.details)).toContain('CERTEN did not say which payments');
      }
      const done = await run([...send, ...list, '--accept-unlisted-voids']);
      expect([done.code, g.signatures], done.stdout + done.stderr).toEqual([0, 1]);
      expect(envelope(done).data).toMatchObject({ voidedPayments: null });
    }, 90_000);
    it('shows what the change voids before it signs, and asks again only when a payment is lost', async () => {
      const { world: g, run, home } = await start();
      g.oneBook();
      g.voids = { as_of: 'x', chain_id: 84532, kernel: K1, payments: [{ tx_hash: '0a'.repeat(32) }], approvals: { voided: 'all', listed: false }, message: 'm' };
      await file(home);
      const done = await run([...send, ...list]);
      expect(done.code, done.stdout + done.stderr).toBe(0);
      expect(done.stderr).toMatch(new RegExp(`is void, and so is every digest the account approved before[^]*CERTEN knows of 1 that has not run[^]*${'0a'.repeat(32)}`));
      expect(envelope(done).data).toMatchObject({ voidedPayments: ['0a'.repeat(32)] });
      for (const [payments, yes, says, want, asked] of [[['0a'], false, false, false, 1], [['0a'], false, true, true, 1], [['0a'], true, false, true, 0], [[], false, false, true, 0], [null, false, false, false, 1], [null, false, true, true, 1]] as const) {
        let n = 0;
        const prompter = { interactive: true, confirm: async () => { n += 1; return says; } } as unknown as Parameters<typeof askBeforeVoids>[1];
        expect([await askBeforeVoids(yes, prompter)({ lines: ['x'], payments: payments && [...payments] }), n]).toEqual([want, asked]);
      }
    }, 60_000);
    it('demands the release list, and refuses what is not on it, a payment, a window that is over and an account without books of its own', async () => {
      const { world: g, run, home } = await start();
      g.oneBook();
      await file(home);
      const refused = async (...args: string[]) => { const r = await run([...send, ...args]); return [r.code, envelope(r).error!.code, JSON.stringify(envelope(r).error!.details ?? {}).match(/verifier_not_released|own_authority|window/)?.[0]]; };
      expect((await run(send)).code).toBe(2);
      expect(await refused('--release', 'other.json')).toEqual([1, 'KERNEL_REVIEW_REFUSED', 'verifier_not_released']);
      await file(home, { now: NOW - 7200, notBefore: NOW - 7200, notAfter: NOW - 60 });
      writeFileSync(join(home, 'context.json'), JSON.stringify({ now: NOW - 3600 }));
      expect(await refused(...list, '--context', 'context.json')).toEqual([1, 'KERNEL_REVIEW_REFUSED', 'window']);
      await file(home, { principalOrControlUrl: `${ADI}/kernel`, legs: [{ chainId: 84532, kernel: K1, calls: [{ target: '0x' + '77'.repeat(20), value: '1' }] }] });
      expect((await refused(...list)).slice(0, 2)).toEqual([2, 'INVALID_ARGUMENT']);
      await file(home);
      g.accounts[`${ADI}/control`].authorities = [];
      expect(await refused(...list)).toEqual([1, 'KERNEL_REVIEW_REFUSED', 'own_authority']);
      expect([g.signatures, g.log]).toEqual([0, []]);
    }, 90_000);
  });
  it('one that is not deployed is a failure, said once, with how far each is and no address', async () => {
    const { world: g, run } = await start('c1', 'c2');
    g.fail = true;
    const r = await run([...create, ...control]);
    expect(r.code).toBe(1);
    const e = envelope(r).error!;
    expect(e).toMatchObject({ code: 'KERNELS_INCOMPLETE', details: { kernels: [{ state: 'failed', reason: 'reverted' }] } });
    expect(JSON.stringify(e)).not.toContain(AT);
  }, 60_000);
  it('refuses a time that is none before it asks anybody', async () => {
    const { world: g, run } = await start();
    const r = await run([...create, '--timeout', '0']);
    expect([r.code === 0, envelope(r).error!.code, g.log]).toEqual([false, 'INVALID_ARGUMENT', []]);
  }, 60_000);
});

describe('certen kernel next', () => {
  const { A, C, A2, C2 } = PAIRS;
  let w: Moving;
  let home: string;
  beforeEach(async () => { w = await new Moving().start(); home = newHome(); close = () => w.stop(); writeFileSync(join(home, 'release.json'), JSON.stringify(RELEASE)); });
  const nextArgs = (...more: string[]) => ['--json', 'kernel', 'next', MOVING.kernel, '--control', MOVING.control, '--chain-id', '84532', '--rpc', w.url, '--accumulate-rpc', w.url, '--release', 'release.json', ...more];
  const next = (...more: string[]) => certen(nextArgs(...more), { home });
  const to = ['--anchor', A2.anchor];
  const files = ['--spec-out', 'spec.json', '--context-out', 'context.json'];

  it('leads through the two changes, and what it writes builds', async () => {
    const build = () => certen(['--json', 'kernel', 'build', '--spec', 'spec.json', '--context', 'context.json', '--rpc', `84532=${w.url}`, '--accumulate-rpc', w.url, '--release', 'release.json'], { home });
    expect(envelope(await next()).error).toMatchObject({ code: 'KERNEL_NEXT_PAIR', message: expect.stringContaining(A2.anchor) });
    for (const [state, ops, then] of [['add', [A2, C2], [A, C, A2, C2]], ['remove', [A, C], [A2, C2]]] as const) {
      const r = await next(...to, ...files);
      expect(r.code, r.stderr).toBe(0);
      expect(envelope(r).data).toMatchObject({ state, ready: true, partition: 'BVN1', ops: ops.map((v) => ({ kind: state, addr: v.address })) });
      const built = await build();
      expect(built.code, built.stdout + built.stderr).toBe(0);
      expect(envelope(built).data!.findings.map((f: { rule: string }) => f.rule)).toEqual(['control_change']);
      ran(w, [...then]);
    }
    const done = envelope(await next(...to, ...files)).data;
    expect(done).toMatchObject({ state: 'done', spec: null });
    expect(done!.say[0]).toContain('The old pair is gone');
  }, 90_000);
  it('says why not yet, writes no spec and is a failure to a script; --wait waits until it is time', async () => {
    const change = await w.change([{ kind: 'add', addr: A2.address, codeHash: A2.codeHash }, { kind: 'add', addr: C2.address, codeHash: C2.codeHash }]);
    w.written = [change];
    const early = await next(...to, ...files);
    expect([early.code, existsSync(join(home, 'spec.json'))]).toEqual([1, false]);
    expect(envelope(early).error).toMatchObject({ code: 'KERNEL_NEXT_NOT_YET', message: expect.stringMatching(/first change cannot be made yet.*signed and has not run/), details: { state: 'add', waits: [{ why: 'execution', txHash: change.hash }] } });
    let asked = 0;
    w.onAsk = () => { if (++asked === 3) { w.onAsk = undefined; ran(w, [A, C, A2, C2]); } };
    const waited = await next(...to, ...files, '--wait', '1', '--every', '0.1');
    expect(waited.code, waited.stdout + waited.stderr).toBe(0);
    expect(envelope(waited).data).toMatchObject({ state: 'remove', ready: true });
    expect(existsSync(join(home, 'spec.json'))).toBe(true);
    w.written = [await w.change([{ kind: 'remove', addr: A.address }])];
    expect(envelope(await next(...to, '--wait', '0.01', '--every', '0.1')).error!.code).toBe('KERNEL_NEXT_NOT_YET');
    expect((await next(...to, '--every', '0')).code).toBe(2);
  }, 90_000);
  it('--wait goes on when a node does not answer once, and stops at an answer that no asking changes', async () => {
    w.written = [await w.change([{ kind: 'add', addr: A2.address, codeHash: A2.codeHash }, { kind: 'add', addr: C2.address, codeHash: C2.codeHash }])];
    let asked = 0;
    w.onAsk = () => { asked++; if (asked === 3) w.silent = 2; if (asked === 8) { w.onAsk = undefined; ran(w, [A, C, A2, C2]); } };
    const waited = await next(...to, '--wait', '1', '--every', '0.1');
    expect(waited.code, waited.stdout + waited.stderr).toBe(0);
    expect([envelope(waited).data!.state, w.silent]).toEqual(['remove', 0]);
    // The first question of all is not asked again: a wrong address is said at once.
    w.silent = 1;
    expect(envelope(await next(...to, '--wait', '1', '--every', '0.1')).error!.code).toMatch(/^KERNEL_(ACCOUNT_UNREADABLE|PARTITION_UNKNOWN)$/);
  }, 90_000);
  it('--moving-to: adds the pair of the partition that the account will be moved to; without that word in the context the review refuses it', async () => {
    const { A9, C9 } = PAIRS;
    const r = await next('--moving-to', 'BVN2', ...files);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(envelope(r).data).toMatchObject({ state: 'add', ready: true, partition: 'BVN1', context: { movingTo: 'BVN2' }, ops: [A9, C9].map((v) => ({ kind: 'add', addr: v.address })) });
    const build = () => certen(['--json', 'kernel', 'build', '--spec', 'spec.json', '--context', 'context.json', '--rpc', `84532=${w.url}`, '--accumulate-rpc', w.url, '--release', 'release.json'], { home });
    const built = await build();
    expect(built.code, built.stdout + built.stderr).toBe(0);
    expect(envelope(built).data!.findings.map((f: { rule: string; level: string }) => [f.rule, f.level])).toEqual(expect.arrayContaining([['verifier_partition', 'warn']]));
    const { movingTo: _word, ...context } = JSON.parse(readFileSync(join(home, 'context.json'), 'utf8')) as Record<string, unknown>;
    writeFileSync(join(home, 'context.json'), JSON.stringify(context));
    const refused = await build();
    expect([refused.code, envelope(refused).error!.code]).toEqual([1, 'KERNEL_REVIEW_REFUSED']);
    // For the validators' verifier nobody signs any more: an account that has only that is not got ready, and one that has a pair too is told what goes first.
    const list = readFileSync(join(home, 'release.json'), 'utf8'), marked = JSON.parse(list);
    marked.chains['84532'].nobodySigns = [PAIRS.V1.address];
    writeFileSync(join(home, 'release.json'), JSON.stringify(marked));
    w.has = [PAIRS.V1];
    const dead = await next('--moving-to', 'BVN2');
    expect([dead.code, envelope(dead).error!.code]).toEqual([1, 'KERNEL_NOBODY_SIGNS']);
    w.has = [A, C, PAIRS.V1];
    expect(envelope(await next('--moving-to', 'BVN2')).error).toMatchObject({ code: 'KERNEL_NEXT_PAIR', message: expect.stringMatching(/nothing else: V1 /) });
    writeFileSync(join(home, 'release.json'), list);
    // In the middle of a change of pairs: the older one makes room.
    w.has = [A, C, A2, C2];
    expect(envelope(await next('--moving-to', 'BVN2')).data).toMatchObject({ state: 'clear', ready: true, ops: [{ addr: A.address }, { addr: C.address }] });
    expect(envelope(await next('--moving-to', 'BVN2', '--keep-anchor', A.anchor)).data).toMatchObject({ state: 'clear', ops: [{ addr: A2.address }, { addr: C2.address }] });
    expect((await next('--keep-anchor', A.anchor)).code).toBe(2);
    w.has = [A, C, A9, C9];
    expect((await certen(nextArgs('--moving-to', 'BVN2').filter((x) => x !== '--json'), { home })).stdout).toContain('Before the move to BVN2: ready');
    w.levels = { BVN2: 1 };
    const early = await certen(nextArgs('--moving-to', 'BVN2').filter((x) => x !== '--json'), { home });
    expect(early.stdout).toMatch(/not ready yet[^]*do not let the account be moved before that/);
  }, 90_000);
  it('--moving-to that names nothing, the partition where the account is, or one that Accumulate does not have: refused by name, and no file is touched', async () => {
    expect((await next(...to, ...files)).code).toBe(0);
    const spec = readFileSync(join(home, 'spec.json'), 'utf8');
    const empty = await next('--moving-to', '', ...files);
    expect([empty.code, envelope(empty).error!.code, readFileSync(join(home, 'spec.json'), 'utf8')]).toEqual([2, 'KERNEL_MOVING_TO', spec]);
    for (const [where, says] of [['BVN1', /is on partition BVN1 already/], ['BVN7', /has no partition BVN7/]] as const) {
      const r = await next('--moving-to', where, ...files);
      expect([r.code, envelope(r).error, existsSync(join(home, 'spec.json'))]).toEqual([1, expect.objectContaining({ code: 'KERNEL_MOVING_TO', message: expect.stringMatching(says) }), false]);
    }
  }, 90_000);
  it('names the entry of a stranger and goes on', async () => {
    const evil = await w.suggested([{ kind: 'add', addr: `0x${'66'.repeat(20)}`, codeHash: `0x${'66'.repeat(32)}` }], 3650 * 86_400);
    w.waiting = [evil];
    expect(envelope(await next(...to)).data).toMatchObject({ ready: true, notYours: [{ txHash: evil.hash }], say: expect.arrayContaining([expect.stringMatching(/is not yours/)]) });
  }, 90_000);
  it('says by name that an account with only version 4 cannot be changed after the update, and on how many nodes that rests', async () => {
    w.has = [PAIRS.OLD];
    const other = await new Moving().start();
    try { expect(envelope(await next(...to, '--second-accumulate-rpc', other.url)).error!.message).toMatch(/both say so/); } finally { other.stop(); }
    const r = await next(...to, ...files);
    expect([r.code, envelope(r).error, existsSync(join(home, 'spec.json'))]).toEqual([1, expect.objectContaining({ code: 'KERNEL_UPDATE_PASSED', message: expect.stringMatching(/do not give the account up on it/), next: expect.stringContaining('kernel create') }), false]);
  }, 90_000);
  it('a change that was written two blocks before the update can still run: not yet, and the account is not to be given up', async () => {
    w.has = [PAIRS.OLD];
    const e = await w.change([A2, C2].map((x) => ({ kind: 'add', addr: x.address, codeHash: x.codeHash })), 100 * 3600);
    w.written = [e]; w.blocks[e.hash] = w.turned - 2;
    const r = await next(...to, ...files), error = envelope(r).error!;
    expect([r.code, error.code, existsSync(join(home, 'spec.json'))]).toEqual([1, 'KERNEL_NEXT_NOT_YET', false]);
    expect(error.message).toMatch(/do not give the account up/);
    expect(JSON.stringify(error)).not.toMatch(/kernel create|cannot be said/);
    expect(error.details).toMatchObject({ waits: [{ why: 'execution', txHash: e.hash, block: 1998, rulesFrom: 2000, provable: true }], newPair: 'coming', rivals: [] });
    w.blocks[e.hash] = w.turned - 1;
    expect(envelope(await next(...to, ...files)).error).toMatchObject({ code: 'KERNEL_UPDATE_PASSED', details: { changes: [{ why: 'too_late', block: 1999 }] } });
  }, 90_000);
  it('a level that cannot be read is not yet: no spec, exit 1, and --wait asks again', async () => {
    w.has = [PAIRS.OLD, A2, C2]; w.level = null;
    const blind = await next(...to, ...files);
    expect([blind.code, existsSync(join(home, 'spec.json')), envelope(blind).error]).toEqual([1, false, expect.objectContaining({ code: 'KERNEL_NEXT_NOT_YET', details: expect.objectContaining({ updateLevel: null, waits: [expect.objectContaining({ why: 'update_unknown' })] }) })]);
    // The reviewer's case: one lost answer in the middle of the waiting ends nothing, and gives nothing.
    w.level = 0;
    let asked = 0;
    w.onAsk = () => { asked++; if (asked === 3) w.level = null; if (asked === 7) { w.onAsk = undefined; w.level = 2; } };
    const waited = await next(...to, ...files, '--wait', '1', '--every', '0.1');
    expect(waited.code, waited.stdout + waited.stderr).toBe(0);
    expect(envelope(waited).data).toMatchObject({ state: 'remove', updateLevel: 2 });
    w.has = [A2, C2]; w.level = null;
    const done = await next(...to);
    expect([done.code, envelope(done).error!.message]).toEqual([1, expect.stringMatching(/cannot be said yet that all is done/)]);
  }, 90_000);
  it('--context-out is a new file, or the one that this command wrote before', async () => {
    const context = join(home, 'context.json');
    writeFileSync(context, '{"mine":true}');
    const r = await next(...to, ...files);
    expect([r.code, envelope(r).error!.code, envelope(r).error!.message, readFileSync(context, 'utf8'), existsSync(join(home, 'spec.json'))]).toEqual([2, 'KERNEL_SPEC_FILE_TAKEN', expect.stringMatching(/--context-out/), '{"mine":true}', false]);
    rmSync(context);
    for (let i = 0; i < 2; i++) expect((await next(...to, ...files)).code).toBe(0);
    expect(JSON.parse(readFileSync(context, 'utf8'))).toMatchObject({ partition: 'BVN1', paymentPartition: 'BVN1' });
  }, 90_000);
  it('while a change waits, the context that its other signers check it with stays; the spec goes', async () => {
    const context = join(home, 'context.json'), spec = join(home, 'spec.json');
    expect((await next(...to, ...files)).code).toBe(0);
    const was = readFileSync(context, 'utf8');
    w.waiting = [w.signed(await w.change([{ kind: 'add', addr: A2.address, codeHash: A2.codeHash }, { kind: 'add', addr: C2.address, codeHash: C2.codeHash }]))];
    const r = await next(...to, ...files);
    expect([r.code, envelope(r).error!.code, existsSync(spec), readFileSync(context, 'utf8')]).toEqual([1, 'KERNEL_NEXT_NOT_YET', false, was]);
    w.waiting = []; ran(w, [A, C, A2, C2]);
    expect((await next(...to, ...files)).code).toBe(0);
    expect(JSON.parse(readFileSync(context, 'utf8'))).not.toEqual(JSON.parse(was));
  }, 90_000);
  it('a payment signed by a key of another kind, or a node that stands still: no spec', async () => {
    const paid = w.signed(await w.payment());
    paid.signatures.records[0].signatures.records[0].message.signature.type = 'ecdsaSha256';
    w.waiting = [paid];
    const r = await next(...to, ...files);
    expect([r.code, envelope(r).error!.code, existsSync(join(home, 'spec.json'))]).toEqual([1, 'KERNEL_NEXT_NOT_YET', false]);
    w.waiting = []; w.age = 3600;
    const old = await next(...to, ...files);
    expect([old.code, envelope(old).error!.code, existsSync(join(home, 'spec.json'))]).toEqual([1, 'KERNEL_ACCOUNT_UNREADABLE', false]);
  }, 90_000);
  it('a file that somebody puts there during --wait stays as it is', async () => {
    w.has = [PAIRS.OLD, A2, C2]; w.level = 0;
    let asked = 0;
    w.onAsk = () => { if (++asked === 5) { w.onAsk = undefined; writeFileSync(join(home, 'spec.json'), '{"mine":true}'); w.level = 2; } };
    const r = await next(...to, ...files, '--wait', '1', '--every', '0.1');
    expect([r.code, envelope(r).error!.code, readFileSync(join(home, 'spec.json'), 'utf8')]).toEqual([2, 'KERNEL_SPEC_FILE_TAKEN', '{"mine":true}']);
  }, 90_000);
  it('build and review read what the account has and which level runs themselves, or say that they could not', async () => {
    const { OLD } = PAIRS, remove = (...v: { address: string }[]) => v.map((x) => ({ kind: 'remove', addr: x.address })), legs = (ops: object[]) => [{ chainId: 84532, kernel: MOVING.kernel, ops }];
    const rpc = ['--rpc', `84532=${w.url}`], node = ['--accumulate-rpc', w.url], nobody = ['--accumulate-rpc', 'http://127.0.0.1:9/v3'];
    const review = async (...more: string[]) => {
      const e = envelope(await certen(['--json', 'kernel', 'review', 'intent.json', '--release', 'release.json', ...more], { home }));
      return ((e.error?.details as any)?.findings ?? e.data?.findings).filter((f: any) => f.level === 'refuse' || f.rule === 'update_level_unknown').map((f: any) => `${f.rule}:${f.level}`);
    };
    const build = async (ops: object[], ...more: string[]) => {
      writeFileSync(join(home, 'spec.json'), JSON.stringify({ principalOrControlUrl: MOVING.control, legs: legs(ops) }));
      return certen(['--json', 'kernel', 'build', '--spec', 'spec.json', '--out', 'intent.json', '--release', 'release.json', ...rpc, ...more], { home });
    };
    // The day before the update: back to version 4 alone. It would run, and nobody has said a word about any level.
    w.has = [A, C, OLD]; w.level = 0;
    const back = await build(remove(A, C), ...node);
    expect([back.code, envelope(back).error!.code, JSON.stringify(envelope(back).error!.details)]).toEqual([1, 'KERNEL_REVIEW_REFUSED', expect.stringContaining('update_coming')]);
    // The same intent, written elsewhere.
    const intent = await buildKernelIntent({ principalOrControlUrl: MOVING.control, evm: { getCode: async () => '0x6080', call: async () => `0x${'0'.repeat(63)}1` }, legs: legs(remove(A, C)) } as never);
    writeFileSync(join(home, 'intent.json'), JSON.stringify(kernelIntentToJson(intent)));
    expect(await review(...rpc, ...node)).toEqual(['update_coming:refuse']);
    // After the update that same change can no longer be proved either.
    w.level = 2;
    expect(await review(...rpc, ...node)).toEqual(['update_level:refuse']);
    // Without a node of the chain nobody knows what is left, and without one of Accumulate which level runs: both are said.
    expect(await review(...node)).toEqual(['update_coming_unknown:refuse']);
    expect(await review(...nobody)).toEqual(['update_level_unknown:warn', 'update_coming_unknown:refuse']);
    writeFileSync(join(home, 'known.json'), JSON.stringify({ partition: 'BVN1', currentVerifiers: { [`84532:${MOVING.kernel}`]: [A2, C2, A, C].map((v) => v.address) } }));
    expect(await review('--context', 'known.json', ...nobody)).toEqual(['update_level_unknown:refuse']);
    // What a file says of the verifiers does not outweigh the kernel.
    expect(await review('--context', 'known.json', ...rpc, ...node)).toEqual(['update_level:refuse']);
    // The way there stays open the day before.
    w.has = [OLD]; w.level = 0;
    const there = await build([A, C].map((v) => ({ kind: 'add', addr: v.address, codeHash: v.codeHash })), ...node);
    expect(there.code, there.stdout + there.stderr).toBe(0);
    w.account = 'acc://elsewhere.acme/kernel';
    expect(envelope(await build(remove(OLD), ...node)).error!.code).toBe('KERNEL_ACCOUNT_DIFFERS');
  }, 120_000);
  it('leaves no spec of an old change, touches no file of others, and send refuses a change that has run', async () => {
    const send = (...more: string[]) => certen(['--json', 'kernel', 'send', 'intent.json', '--release', 'release.json', '--key-page', 'acc://harbor.acme/control-book/1', '--sign-with', 'nobody', '--accumulate-rpc', w.url, ...more], { home });
    const refused = async (...more: string[]) => { const e = envelope(await send(...more)).error!; return [e.code, JSON.stringify(e.details)]; };
    ran(w, [A, C, A2, C2]);
    expect((await next(...to, ...files)).code).toBe(0);
    expect((await certen(['--json', 'kernel', 'build', '--spec', 'spec.json', '--context', 'context.json', '--rpc', `84532=${w.url}`, '--accumulate-rpc', w.url, '--release', 'release.json', '--out', 'intent.json'], { home })).code).toBe(0);
    writeFileSync(join(home, 'before.json'), readFileSync(join(home, 'context.json')));
    ran(w, [A2, C2]);
    expect(envelope(await next(...to, ...files)).data!.state).toBe('done');
    expect(existsSync(join(home, 'spec.json'))).toBe(false);
    // The context is of `done`: enough for the review, and the kernel itself says it as well.
    expect(await refused('--context', 'context.json')).toEqual(['KERNEL_REVIEW_REFUSED', expect.stringContaining('verifier_not_there')]);
    expect(await refused('--rpc', `84532=${w.url}`)).toEqual(['KERNEL_REVIEW_REFUSED', expect.stringMatching(/epoch_passed.*verifier_not_there/)]);
    writeFileSync(join(home, 'spec.json'), '{"mine":true}');
    const taken = await next(...to, ...files);
    expect([taken.code, envelope(taken).error!.code, readFileSync(join(home, 'spec.json'), 'utf8')]).toEqual([2, 'KERNEL_SPEC_FILE_TAKEN', '{"mine":true}']);
    // A node of another chain is no node for this change; and the level is read again.
    const elsewhere = envelope(await send('--rpc', `1=${w.url}`)).error!;
    expect([elsewhere.code, elsewhere.message]).toEqual(['INVALID_ARGUMENT', expect.stringMatching(/no node for chain 84532/)]);
    w.has = [A, C, A2, C2]; w.level = 1;
    expect(await refused('--context', 'before.json')).toEqual(['KERNEL_REVIEW_REFUSED', expect.stringContaining('update_level')]);
    w.has = [A2, C2]; w.level = 2;
    // An error leaves no old spec either.
    writeFileSync(join(home, 'spec.json'), JSON.stringify({ writtenBy: 'certen kernel next' }));
    w.silent = 9;
    expect([(await next(...to, ...files)).code, existsSync(join(home, 'spec.json'))]).toEqual([1, false]);
  }, 120_000);
  it('send believes no partition and no payment account from a file', async () => {
    const send = async (context: object, ...more: string[]) => {
      writeFileSync(join(home, 'given.json'), JSON.stringify(context));
      return envelope(await certen(['--json', 'kernel', 'send', 'intent.json', '--context', 'given.json', '--release', 'release.json', '--key-page', 'acc://harbor.acme/control-book/1', '--sign-with', 'nobody', '--accumulate-rpc', w.url, ...more], { home })).error!;
    };
    expect((await next(...to, ...files)).code).toBe(0);
    expect((await certen(['--json', 'kernel', 'build', '--spec', 'spec.json', '--context', 'context.json', '--rpc', `84532=${w.url}`, '--accumulate-rpc', w.url, '--release', 'release.json', '--out', 'intent.json'], { home })).code).toBe(0);
    w.account = 'acc://elsewhere.acme/kernel'; w.partitions['acc://elsewhere.acme'] = 'BVN2';
    const rpc = ['--rpc', `84532=${w.url}`];
    expect((await send({ paymentPartition: 'BVN1' }, ...rpc)).code).toBe('KERNEL_ACCOUNT_DIFFERS');
    expect((await send({ paymentPartition: 'BVN1', paymentAccount: MOVING.account }, ...rpc)).code).toBe('KERNEL_ACCOUNT_DIFFERS');
    const right = await send({ paymentPartition: 'BVN1', paymentAccount: w.account }, ...rpc);
    expect([right.code, JSON.stringify(right.details)]).toEqual(['KERNEL_REVIEW_REFUSED', expect.stringContaining('kernel_two_partitions')]);
  }, 120_000);
  it('the commands of the guide: joined by &&, and the line for the other signers is one that `pending sign` takes', async () => {
    const guide = readFileSync(new URL('../../../docs/guides/kernel-intents.md', import.meta.url), 'utf8');
    const block = (start: string) => new RegExp(`\`\`\`bash\n(${start}[^\`]*)\`\`\``).exec(guide)![1]!.replace(/\\\n\s*/g, '').trim();
    const steps = block('certen kernel next').split('\n');
    expect(steps.map((l) => l.endsWith('&&'))).toEqual([true, true, false]);
    expect(steps[2]).toContain('--rpc 84532=');
    const keys = envelope(await certen(['--json', 'keys', 'generate', '--name', 'second', '--no-passphrase'], { home })).data as Record<string, string>;
    const hash = 'ab'.repeat(32), seen: { path: string; body: string }[] = [];
    const gateway = http.createServer((req, res) => { let body = ''; req.on('data', (c) => { body += c; }); req.on('end', () => { seen.push({ path: req.url!, body }); res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":{"code":"NOT_FOUND","message":"no"}}'); }); });
    await new Promise<void>((r) => { gateway.listen(0, '127.0.0.1', r); });
    try {
      writeFileSync(join(home, 'context.json'), '{}');
      const line = block('certen pending sign').replace('<hash>', hash).replace('<their public key>', (keys.public_key ?? keys.publicKey)!).replace('<their key>', 'second');
      expect(line).not.toMatch(/[<>]/);
      const r = await certen(['--json', ...line.split(/\s+/).slice(1)], { home, apiUrl: `http://127.0.0.1:${(gateway.address() as { port: number }).port}`, env: { CERTEN_API_KEY: 'k' } });
      expect([r.code === 2, envelope(r).error!.code], r.stdout + r.stderr).toEqual([false, 'NOT_FOUND']);
      expect(seen.length).toBeGreaterThan(0);
    } finally { gateway.close(); }
  }, 90_000);
  it('asks about payments that would be lost, and goes on when they may be', async () => {
    w.written = [await w.payment()];
    expect(envelope(await next(...to)).error).toMatchObject({ code: 'KERNEL_NEXT_NOT_YET', details: { waits: [{ why: 'payment', txHash: w.written[0]!.hash }] } });
    expect(envelope(await next(...to, '--void-payments')).data).toMatchObject({ state: 'add', ready: true });
  }, 90_000);
  it('writes no spec when more entries wait than are looked at, until somebody says that it may go on', async () => {
    const e = w.signed(await w.payment(), STRANGER);
    w.waiting = Array.from({ length: 1001 }, () => e);
    const r = await next(...to, ...files);
    expect([r.code, envelope(r).error]).toMatchObject([1, { code: 'KERNEL_NEXT_NOT_YET', message: expect.stringMatching(/1001 entries wait.*--accept-unseen/), details: { waits: [{ why: 'unseen', account: MOVING.account }] } }]);
    expect(existsSync(join(home, 'spec.json'))).toBe(false);
    expect((await next(...to, ...files, '--accept-unseen')).code).toBe(0);
    expect(existsSync(join(home, 'spec.json'))).toBe(true);
  }, 120_000);
  it('refuses a kernel whose two accounts are on two partitions, and send reads both again', async () => {
    const far = 'acc://elsewhere.acme/kernel';
    w.account = far;
    expect(envelope(await next(...to)).error).toMatchObject({ code: 'KERNEL_ACCOUNT_DIFFERS' });
    expect((await next(...to, '--account', far, ...files)).code).toBe(0);
    expect((await certen(['--json', 'kernel', 'build', '--spec', 'spec.json', '--context', 'context.json', '--rpc', `84532=${w.url}`, '--accumulate-rpc', w.url, '--release', 'release.json', '--out', 'intent.json'], { home })).code).toBe(0);
    // It was one partition when the file was written, and is not when it is signed.
    w.partitions['acc://elsewhere.acme'] = 'BVN2';
    expect(envelope(await next(...to, '--account', far)).error).toMatchObject({ code: 'KERNEL_TWO_PARTITIONS', message: expect.stringMatching(/BVN2.*BVN1.*Nothing was signed/) });
    const sent = envelope(await certen(['--json', 'kernel', 'send', 'intent.json', '--context', 'context.json', '--release', 'release.json', '--key-page', 'acc://harbor.acme/control-book/1', '--sign-with', 'nobody', '--accumulate-rpc', w.url, '--yes'], { home })).error!;
    expect([sent.code, JSON.stringify(sent.details)]).toEqual(['KERNEL_REVIEW_REFUSED', expect.stringContaining('kernel_two_partitions')]);
    const context = JSON.parse(readFileSync(join(home, 'context.json'), 'utf8'));
    writeFileSync(join(home, 'context.json'), JSON.stringify({ ...context, paymentPartition: 'BVN2' }));
    for (const args of [['build', '--spec', 'spec.json', '--rpc', `84532=${w.url}`, '--accumulate-rpc', w.url], ['review', 'intent.json', '--accumulate-rpc', w.url]]) {
      const e = envelope(await certen(['--json', 'kernel', ...args, '--context', 'context.json', '--release', 'release.json'], { home })).error!;
      expect([e.code, JSON.stringify(e.details)], args[0]).toEqual(['KERNEL_REVIEW_REFUSED', expect.stringContaining('kernel_two_partitions')]);
    }
  }, 120_000);
});
