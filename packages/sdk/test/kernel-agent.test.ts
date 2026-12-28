import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CertenAgent, CertenClient, claimsOfRequest, eventTopic, type CertenAgentState } from '../src/index.js';
import { AT, World, c1, c2, hashOf, payer } from './helpers/kernel-world.js';
import { honestKernel } from './helpers/honest-kernel.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
/** `CertenAgent` with a kernel account, against an Accumulate and a gateway that keep state (helpers/kernel-world.ts), and that take payments besides. */
const PAGE = 'acc://harbor.acme/book/1';
const ABSTRACT = `0x${'ac'.repeat(20)}`;
const BEEF = `0x${'be'.repeat(20)}`;
const USDC = `0x${'cc'.repeat(20)}`;
const BANK = 'acc://bank.acme/book';
const signer = { ...payer, publicKeyHash: hashOf(payer.publicKey) };

class PayingWorld extends World {
  balance = '0.5';
  /** What the gateway makes of a payment, besides what was asked. */
  change?: Parameters<typeof honestKernel>[1];
  linked: any[] = [];
  seen: { method: string; path: string; body: any }[] = [];
  closed = false;
  override answer(method: string, path: string, q: any): { status: number; body: any } {
    this.seen.push({ method, path, body: q });
    if (path === '/v1/chains') {
      const chain = (id: string, chainId: number) => ({ id, chainId, family: 'evm', displayName: id, environment: 'testnet', explorer: 'https://x', status: 'live', contracts: {}, enabled: true, kernel: { partitions: ['bvn1'], required: this.closed } });
      const r = super.answer(method, path, q);
      return { ...r, body: { ...r.body, chains: [chain('base-sepolia', 84532), chain('telcoin-adiri', 2017)] } };
    }
    if (path === '/v1/identity' && method === 'POST') return { status: 202, body: { id: 'i1', adi_url: this.adi, key_page_url: PAGE, status: 'creating', chain_accounts: [] } };
    if (method === 'GET' && path === '/v1/identity/i1') {
      const r = super.answer(method, path, q);
      return { ...r, body: { ...r.body, can_sign: true, credit_balance: 500, chain_accounts: this.linked } };
    }
    if (path === '/v1/billing/balance') return { status: 200, body: { currency: 'USD', available_usd: '5', held_usd: '0', credit_limit_usd: '0', spendable_usd: '5', remaining_usd: '5', pending_intents: 0, status: 'active' } };
    if (path === `/v1/chains/base-sepolia/addresses/${AT}/balance`) return { status: 200, body: { balance: this.balance } };
    if (path === '/v1/transaction') {
      if (q.execution !== 'kernel') return { status: 409, body: { error: 'closed', code: 'LEGACY_INTAKE_CLOSED' } };
      return { status: 201, body: this.made };
    }
    if (path === '/v1/transaction/intent-1/signature') return { status: 200, body: { status: 'submitted' } };
    if (path === '/v1/transaction/intent-1') return { status: 200, body: { intent_id: 'intent-1', execution_mode: 'kernel', status: 'completed', proof_id: null, accum_tx_hash: 'ab'.repeat(32) } };
    if (path === '/v1/transaction/intent-1/evidence/share') return { status: 201, body: { share: { id: 's1', intent_id: 'intent-1' }, url: 'https://g.example/e' } };
    // An authority operation that names no account is one on the identity itself.
    if (path === '/v1/governance' && /authority/.test(q.operations[0].type)) return super.answer(method, path, { ...q, operations: q.operations.map((o: any) => ({ account_url: this.adi, ...o })) });
    if (path.startsWith('/v1/proof/tx/')) return { status: 200, body: {} };
    return super.answer(method, path, q);
  }
  made: any;
  asked(path: string) { return this.seen.filter((e) => e.method === 'POST' && e.path === path).map((e) => e.body); }
}

let world: PayingWorld;
let client: CertenClient;
beforeEach(async () => { world = new PayingWorld(); client = await world.start(); });
afterEach(() => world.stop());

/** The world answers at once and building a payment takes a promise: it is made here, for the request that the agent is about to send. */
const prepare = async (contractCall?: object, o = world.change) => {
  world.made = (await honestKernel({
    intent: { adiUrl: 'acc://harbor.acme', legs: [contractCall ? { legId: 'leg-1', chain: 'base-sepolia', fromAddress: AT, contractCall } : { chain: 'base-sepolia', fromAddress: AT, toAddress: BEEF, amount: '0.001' }] }, signer_public_key: signer.publicKey,
  }, { adi: 'acc://harbor.acme', ...o })).body;
};
const kernel = { controlKeys: [c1.publicKey, c2.publicKey], controlSigners: [c1] };
const quick = { timeoutMs: 20_000, pollIntervalMs: 5 };
const old = (more: Partial<CertenAgentState> = {}): CertenAgentState => ({ identityId: 'i1', adiUrl: 'acc://harbor.acme', keyPageUrl: PAGE, accounts: {}, ...more });
const ready = async (more: Partial<CertenAgentState> = {}) => {
  const agent = new CertenAgent(client, signer, old(more));
  await agent.linkChain('base-sepolia', { ...quick, kernel });
  world.seen.length = 0;
  return agent;
};

describe('an agent gets a kernel account', () => {
  it('with a new identity: no abstract account is asked for, and the state has the account', async () => {
    const agent = new CertenAgent(client, signer);
    const state = await agent.provision({ name: 'harbor', chains: ['base-sepolia'], ...quick, kernel });
    expect(world.asked('/v1/identity')[0].chains ?? []).toEqual([]);
    expect(world.log).toContain('order base-sepolia');
    expect(world.log).toContain('register');
    expect(state).toEqual({ identityId: 'i1', adiUrl: 'acc://harbor.acme', keyPageUrl: PAGE, accounts: {}, kernels: { 'base-sepolia': { address: AT, account: 'acc://harbor.acme/kernel', control: 'acc://harbor.acme/control' } } });
    expect(agent.account('base-sepolia')).toBe(AT);
  });
  it('on a further chain of the same identity, and the second time nothing is made', async () => {
    const agent = await ready();
    expect(await agent.linkChain('base-sepolia', { ...quick, kernel })).toBe(AT);
    expect(world.seen).toEqual([]);
    // An agent that lost its state finds the account that is there.
    const again = new CertenAgent(client, signer, old());
    const before = world.log.length;
    expect(await again.linkChain('base-sepolia', { ...quick, kernel })).toBe(AT);
    expect(world.log).toHaveLength(before);
  });
  it('says which one is not there yet, and goes on with the same call', async () => {
    world.never = true;
    const agent = new CertenAgent(client, signer, old());
    await expect(agent.linkChain('base-sepolia', { timeoutMs: 1500, pollIntervalMs: 5, kernel })).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_PENDING', message: expect.stringMatching(/base-sepolia.*ordered/) });
    expect(agent.state.kernels).toBeUndefined();
    world.never = false;
    expect(await agent.linkChain('base-sepolia', { ...quick, kernel })).toBe(AT);
  });
  it('and needs the control keys that the command line needs', async () => {
    await expect(new CertenAgent(client, signer, old()).linkChain('base-sepolia', { ...quick, kernel: {} })).rejects.toMatchObject({ code: 'KERNEL_CONTROL_KEYS_MISSING' });
    expect(world.log).toEqual([]);
  });
});

describe('an agent pays from its kernel account', () => {
  it('a transfer goes the kernel way, checked and signed, and the answer says so', async () => {
    const agent = await ready();
    await prepare();
    const shown: string[] = [];
    const sent = await agent.transfer({ chain: 'base-sepolia', to: BEEF, amount: '0.001', beforeSign: (s) => { shown.push(s.kind); } });
    expect(world.asked('/v1/transaction')[0]).toMatchObject({ execution: 'kernel', identity_id: 'i1' });
    expect(world.asked('/v1/transaction/intent-1/signature')[0].signature).toMatch(/^[0-9a-f]{128}$/);
    expect(sent).toMatchObject({ intentId: 'intent-1', execution: 'kernel', fromAddress: AT, signing: { kind: 'kernel payment' } });
    expect(shown).toEqual(['kernel payment']);
  });
  it('so do a token and a contract call', async () => {
    const agent = await ready();
    await prepare({ target: USDC, functionSignature: 'transfer(address,uint256)', args: [BEEF, '1000000'], value: '0', expectedEvents: [{ contract: USDC, topic0: eventTopic('Transfer(address,address,uint256)') }] });
    expect(await agent.token({ chain: 'base-sepolia', token: USDC, to: BEEF, amount: '1000000' })).toMatchObject({ execution: 'kernel' });
    await prepare({ target: USDC, functionSignature: 'poke()', args: [], value: '5', expectedEvents: [{ contract: USDC, topic0: eventTopic('Poked()') }] });
    expect(await agent.call({ chain: 'base-sepolia', call: { target: USDC, functionSignature: 'poke()', args: [], value: '5', expectedEvents: [{ contract: USDC, topic0: eventTopic('Poked()') }] } })).toMatchObject({ execution: 'kernel' });
    expect(world.asked('/v1/transaction').map((b) => b.execution)).toEqual(['kernel', 'kernel']);
  });
  it('both carry what the payment claims, and a claim without a value or with a name that is none is refused before anything is asked', async () => {
    const claims = { subject: { adi: 'acc://agent-7.acme', type: 'agent' as const }, grantRef: { grantId: 'g1', version: 2, grantHash: `0x${'a'.repeat(64)}` }, policyHash: `0x${'c'.repeat(64)}` };
    const { subject, ...inIntent } = claims, call = { target: USDC, functionSignature: 'poke()', args: [], value: '0', expectedEvents: [{ contract: USDC, topic0: eventTopic('Poked()') }] };
    const agent = await ready();
    const ways = [(more: object) => agent.transfer({ chain: 'base-sepolia', to: BEEF, amount: '0.001', ...more }), (more: object) => agent.call({ chain: 'base-sepolia', call, ...more })];
    for (const [i, way] of ways.entries()) {
      await prepare(i ? call : undefined, { change: (p) => { p.claims = claimsOfRequest('acc://harbor.acme', inIntent, subject)!; } });
      world.seen.length = 0;
      await way(claims);
      expect(world.asked('/v1/transaction')).toEqual([expect.objectContaining({ subject, intent: expect.objectContaining(inIntent) })]);
      world.seen.length = 0;
      for (const [bad, said] of [[{ ...claims, grantRef: undefined }, /grantRef is there and undefined/], [{ grant_ref: claims.grantRef }, /"grant_ref" is no parameter of a payment\. Is grantRef meant/], [{ policyhash: claims.policyHash }, /Is policyHash meant/]] as const) {
        await expect(way(bad), String(said)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT', message: expect.stringMatching(said) });
      }
      expect(world.asked('/v1/transaction')).toEqual([]);
    }
  });
  it('one that has both kinds uses the kernel; what the state alone knows decides', async () => {
    const agent = await ready({ accounts: { 'base-sepolia': ABSTRACT } });
    await prepare();
    expect(agent.account('base-sepolia')).toBe(AT);
    expect(await agent.transfer({ chain: 'base-sepolia', to: BEEF, amount: '0.001' })).toMatchObject({ execution: 'kernel', fromAddress: AT });
  });
  it('goes on after a restart from its saved state; an older state loads, and refresh() finds the account', async () => {
    const saved = JSON.stringify((await ready()).state);
    await prepare();
    expect(await new CertenAgent(client, signer, JSON.parse(saved)).transfer({ chain: 'base-sepolia', to: BEEF, amount: '0.001' })).toMatchObject({ execution: 'kernel' });
    const older = new CertenAgent(client, signer, old({ accounts: { 'base-sepolia': ABSTRACT } }));
    expect(older.account('base-sepolia')).toBe(ABSTRACT);
    expect((await older.refresh()).kernels!['base-sepolia']!.address).toBe(AT);
    expect(older.account('base-sepolia')).toBe(AT);
  });
  it.each([
    ['nobody pays for the account', (w: PayingWorld) => { w.paid = []; }, 'KERNEL_NOT_REGISTERED'],
    ['the account holds too little', (w: PayingWorld) => { w.balance = '0.0001'; }, 'KERNEL_ACCOUNT_UNDERFUNDED'],
    ['the key is not on the page', (w: PayingWorld) => { w.accounts[PAGE].keys = []; }, 'KEY_PAGE_DISAGREES'],
  ])('refuses before anything is opened: %s', async (_n, spoil, code) => {
    const agent = await ready();
    spoil(world);
    await expect(agent.transfer({ chain: 'base-sepolia', to: BEEF, amount: '0.001' })).rejects.toMatchObject({ code });
    expect(world.asked('/v1/transaction')).toEqual([]);
  });
  it('skipFundingCheck excuses the balance and nothing else', async () => {
    const agent = await ready();
    world.balance = '0';
    await prepare();
    expect(await agent.transfer({ chain: 'base-sepolia', to: BEEF, amount: '0.001', skipFundingCheck: true })).toMatchObject({ execution: 'kernel' });
    world.paid = [];
    await expect(agent.transfer({ chain: 'base-sepolia', to: BEEF, amount: '0.001', skipFundingCheck: true })).rejects.toMatchObject({ code: 'KERNEL_NOT_REGISTERED' });
  });
  it('signs nothing when the gateway made something else, or its window is over', async () => {
    const agent = await ready();
    const pay = () => agent.transfer({ chain: 'base-sepolia', to: BEEF, amount: '0.001' });
    await prepare(undefined, { change: (p) => { (p.legs[0] as any).calls[0].target = USDC; } });
    await expect(pay()).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH' });
    await prepare(undefined, { change: (p) => { Object.assign(p, { notBefore: 1_700_000_000, notAfter: 1_700_003_600 }); } }).catch(() => undefined);
    await expect(pay()).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH' });
    expect(world.asked('/v1/transaction/intent-1/signature')).toEqual([]);
  });
  it('names the data account that its limits were checked for, and signs no entry on another one', async () => {
    const agent = await ready();
    for (const [make, pay] of [
      [() => prepare(undefined, { change: (p) => { p.principalOrControlUrl = 'acc://harbor.acme/loose'; } }), () => agent.transfer({ chain: 'base-sepolia', to: BEEF, amount: '0.001' })],
      [() => prepare({ target: USDC, functionSignature: 'poke()', args: [], value: '0', expectedEvents: [{ contract: USDC, topic0: eventTopic('Poked()') }] }, { change: (p) => { p.principalOrControlUrl = 'acc://harbor.acme/loose'; } }),
        () => agent.call({ chain: 'base-sepolia', call: { target: USDC, functionSignature: 'poke()', args: [], value: '0', expectedEvents: [{ contract: USDC, topic0: eventTopic('Poked()') }] } })],
    ] as const) {
      await make();
      await expect(pay()).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH', details: { field: 'the account', expected: 'acc://harbor.acme/kernel', actual: 'acc://harbor.acme/loose' } });
    }
    expect(world.asked('/v1/transaction').map((b) => b.intent.account)).toEqual(['acc://harbor.acme/kernel', 'acc://harbor.acme/kernel']);
    expect(world.asked('/v1/transaction/intent-1/signature')).toEqual([]);
  });
  it('gives a receipt that is bound to the transaction it signed, also after a restart when it is told the hash', async () => {
    const agent = await ready();
    await prepare();
    const sent = await agent.transfer({ chain: 'base-sepolia', to: BEEF, amount: '0.001' });
    expect(sent.accumTxHash).toBe(sent.signing!.hashes.transaction);
    // The gateway names abab... for the intent now.
    const r = await agent.receipt('intent-1');
    expect([r.verdict, r.ids.accumulate_tx_hash, r.ids.accumulate_tx_source]).toEqual(['failed', sent.accumTxHash, 'signed']);
    const later = new CertenAgent(client, signer, agent.state);
    expect((await later.receipt('intent-1')).ids.accumulate_tx_source).toBe('gateway');
    expect((await later.receipt('intent-1', { signedTransaction: sent.accumTxHash })).verdict).toBe('failed');
  });
  it('has a link to the evidence of such a payment', async () => {
    expect(await (await ready()).share('intent-1', { label: 'x' })).toMatchObject({ id: 's1', url: 'https://g.example/e' });
    expect(world.asked('/v1/transaction/intent-1/evidence/share')[0]).toMatchObject({ label: 'x', expires_in_hours: 72 });
  });
});

describe('the owner\'s limits on an agent hold for its kernel account', () => {
  it('a signer that the identity demands and the kernel account does not: no payment, and the way to add it is named', async () => {
    const agent = await ready();
    world.accounts['acc://harbor.acme'].authorities.push({ url: BANK });
    await prepare();
    const pay = () => agent.transfer({ chain: 'base-sepolia', to: BEEF, amount: '0.001' });
    await expect(pay()).rejects.toMatchObject({ code: 'KERNEL_ACCOUNT_LACKS_SIGNER', message: expect.stringMatching(/acc:\/\/bank\.acme\/book.*requireSigner/) });
    expect(world.asked('/v1/transaction')).toEqual([]);
    world.accounts['acc://harbor.acme/kernel'].authorities.push({ url: BANK });
    expect(await pay()).toMatchObject({ execution: 'kernel' });
  });
  it('requireSigner and releaseSigner reach the kernel account too, unless one account is named', async () => {
    const agent = await ready();
    world.others.add(BANK);
    const did = await agent.governance.requireSigner(BANK);
    expect(world.asked('/v1/governance').map((b) => b.operations[0].account_url)).toEqual([undefined, 'acc://harbor.acme/kernel']);
    expect(did.kernel_accounts).toHaveLength(1);
    expect(world.accounts['acc://harbor.acme/kernel'].authorities.map((a: any) => a.url)).toEqual(['acc://harbor.acme/book', BANK]);
    world.seen.length = 0;
    await agent.governance.releaseSigner(BANK, { account: 'kernel' });
    expect(world.asked('/v1/governance').map((b) => b.operations[0].account_url)).toEqual(['acc://harbor.acme/kernel']);
    await agent.governance.requireSigner(BANK, { account: 'identity' });
    expect(world.asked('/v1/governance')).toHaveLength(2);
  });
});
