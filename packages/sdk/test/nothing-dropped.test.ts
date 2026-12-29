/**
 * Nothing that a caller names is dropped without a word (parameters.ts): a payment without its further approver, deadline, order or Grant is another payment than was
 * meant, and it would be signed and run. Every call against a gateway that builds honestly what it is asked for. FICTIONAL parties.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CertenAgent, CertenClient, buildKernelIntent, checkIntentSigning, checkKernelSigningData, ed25519Signer, eventTopic, kernelIntentFromJson, kernelIntentToJson, openKernelAccounts, separateKernelControl, setupKernelAccounts, warmUpKernelAccounts, writeKernelIntent, type KernelIntent } from '../src/index.js';
import { ADI, KERNEL, honestKernel } from './helpers/honest-kernel.js';
import { honestGovernance } from './helpers/honest-gateway.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
const BANK = 'acc://bank.acme/book', AUDIT = 'acc://audit.acme/book', TO = `0x${'be'.repeat(20)}`, USDC = `0x${'cc'.repeat(20)}`;
const key = ed25519Signer();
let seen: { path: string; body: any }[], change: Parameters<typeof honestKernel>[1], client: CertenClient, server: http.Server, signed: number;
beforeEach(async () => {
  seen = []; change = {}; signed = 0;
  server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : undefined;
    seen.push({ path: req.url!, body });
    const out = req.url === '/v1/transaction' ? await honestKernel(body, change) : req.url === '/v1/governance' ? honestGovernance(body.operations[0], ADI, { publicKey: body.signer_public_key }) : { status: 200, body: { status: 'submitted' } };
    res.writeHead(out.status, { 'content-type': 'application/json' }).end(JSON.stringify(out.body));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  client = new CertenClient({ apiKey: 'ck_live_test', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, maxRetries: 0 });
});
afterEach(() => { server.closeAllConnections?.(); server.close(); });

const sign = (h: string) => { signed++; return key.sign(h); };
const who = { identityId: 'i', adiUrl: ADI, publicKey: key.publicKey, execution: 'kernel' as const };
const contractCall = { target: USDC, functionSignature: 'poke()', args: [], value: '0', expectedEvents: [{ contract: USDC, topic0: eventTopic('Poked()') }] };
const leg = { chain: 'base-sepolia', fromAddress: KERNEL, toAddress: TO, amount: '0.001' };
const agent = () => {
  const a = new CertenAgent(client, { ...key, sign, publicKeyHash: '00'.repeat(32) }, { identityId: 'i', adiUrl: ADI, keyPageUrl: `${ADI}/book/1`, accounts: {}, kernels: { 'base-sepolia': { address: KERNEL, account: `${ADI}/kernel`, control: `${ADI}/control` } } });
  (a as any).kernelReady = async () => [];           // the limits of the account are tested in kernel-agent.test.ts
  return a;
};
/** Every way to open a payment. */
const WAYS: [string, (more: object) => Promise<unknown>][] = [
  ['execute.send', (more) => client.execute.send({ ...who, chain: 'base-sepolia', toAddress: TO, amount: '0.001', sign, ...more })],
  ['execute.transfer', (more) => client.execute.transfer({ ...who, fromChain: 'accumulate', toChain: 'base-sepolia', toAddress: TO, amount: '0.001', sign, ...more })],
  ['execute.contractCall', (more) => client.execute.contractCall({ ...who, chain: 'base-sepolia', contractCall, sign, ...more })],
  ['agent.transfer', (more) => agent().transfer({ chain: 'base-sepolia', to: TO, amount: '0.001', ...more })],
  ['agent.call', (more) => agent().call({ chain: 'base-sepolia', call: contractCall, ...more })],
  ['agent.token', (more) => agent().token({ chain: 'base-sepolia', token: USDC, to: TO, amount: '5', ...more })],
];
const CREATE = (more: object) => client.transaction.create({ identityId: 'i', execution: 'kernel', intent: { adiUrl: ADI, legs: [leg] }, ...more } as never);

describe('further approvers', () => {
  it.each(WAYS)('%s: they reach the request, the text and the signature', async (_n, way) => {
    const text: string[] = [], soon = new Date(Math.floor(Date.now() / 1000) * 1000 + 3_600_000).toISOString();
    await way({ additionalAuthorities: [BANK, AUDIT], expiresAt: soon, idempotencyKey: 'once', beforeSign: (s: any) => { text.push(...s.text); } });
    expect(seen[0]!.body).toMatchObject({ additional_authorities: [BANK, AUDIT], expires_at: soon });
    expect(text.join('\n')).toContain(BANK);
    expect(text.join('\n')).toContain(AUDIT);
    expect(signed).toBe(1);
  });
  it.each(WAYS)('%s: signs nothing when the gateway leaves one out, and says that it is missing', async (_n, way) => {
    change = { approvers: [BANK] };
    await expect(way({ additionalAuthorities: [BANK, AUDIT] })).rejects.toMatchObject({ message: expect.stringMatching(/does not name every authority that was asked for/) });
    change = { approvers: [BANK, AUDIT] };
    await expect(way({ additionalAuthorities: [BANK] })).rejects.toMatchObject({ message: expect.stringMatching(/would add authorities that were not asked for/) });
    expect(signed).toBe(0);
  });
  it.each([...WAYS, ['transaction.create', CREATE] as (typeof WAYS)[number]])('%s: under another name, or without a value, nothing is asked for', async (_n, way) => {
    for (const k of ['additional_authorities', 'additionalAuthority', 'additionalAuthorites', 'AdditionalAuthorities', 'authorities', 'approvers', 'approver', 'furtherApprovers', 'further_approvers', 'cosigners', 'headerAuthorities']) {
      for (const v of [[BANK], undefined]) await expect(way({ [k]: v }), k).rejects.toMatchObject({ code: 'INVALID_ARGUMENT', message: expect.stringMatching(/Is additionalAuthorities meant\?.*Nothing was asked for or signed/) });
    }
    for (const v of [undefined, null, '']) await expect(way({ additionalAuthorities: v })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT', message: expect.stringMatching(/additionalAuthorities is there and/) });
    expect(seen).toEqual([]);
    await way({ additionalAuthorities: [] });           // an empty list is an answer
    expect(seen[0]!.body.additional_authorities).toBeUndefined();
  });
  it('named in the intent, where the gateway takes them too, are held to the transaction', async () => {
    const intent = { adiUrl: ADI, legs: [leg], additionalAuthorities: [`${BANK}/`, AUDIT.toUpperCase().replace('ACC', 'acc')] };
    const ctx = { adiUrl: ADI, intent, signerPublicKey: key.publicKey, execution: 'kernel' as const };
    const made = async (approvers: string[]) => (await honestKernel({ intent, signer_public_key: key.publicKey }, { approvers })).body.signing_data;
    expect((await checkIntentSigning(await made([BANK, AUDIT]), ctx)).text.join('\n')).toContain(AUDIT);
    await expect(checkIntentSigning(await made([]), ctx)).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH' });
    await expect(checkIntentSigning(await made([BANK]), ctx)).rejects.toMatchObject({ code: 'SIGNING_DATA_MISMATCH' });
    expect(await checkIntentSigning(await made([BANK, AUDIT]), { ...ctx, additionalAuthorities: [AUDIT, BANK] })).toBeTruthy();
    // What a gateway passed over is not signed for either.
    await expect(checkIntentSigning(await made([]), { ...ctx, intent: { adiUrl: ADI, legs: [leg], further_approvers: [BANK] } })).rejects.toThrow(/Is additionalAuthorities meant/);
    for (const beside of [[BANK], []]) await expect(checkIntentSigning(await made([BANK, AUDIT]), { ...ctx, additionalAuthorities: beside })).rejects.toThrow(/additionalAuthorities and intent\.additionalAuthorities differ/);
  });
});

describe('the other limits', () => {
  it.each(WAYS)('%s: a deadline, an idempotency key or the last question that got lost is no payment without it', async (_n, way) => {
    for (const k of ['expiresAt', 'idempotencyKey', 'beforeSign']) {
      for (const v of k !== 'expiresAt' ? [null, ''] : [undefined, null]) await expect(way({ [k]: v }), k).rejects.toMatchObject({ code: 'INVALID_ARGUMENT', message: expect.stringContaining(`${k} is there and`) });
    }
    for (const [k, is] of [['expires_at', 'expiresAt'], ['expiry', 'expiresAt'], ['deadline', 'expiresAt'], ['notAfter', 'expiresAt'], ['idempotency_key', 'idempotencyKey'], ['idempotencykey', 'idempotencyKey'], ['onSign', 'beforeSign'], ['beforeSigning', 'beforeSign']]) {
      await expect(way({ [k!]: 'x' }), k).rejects.toThrow(`Is ${is} meant?`);
    }
    await expect(way({ zebra: 1 })).rejects.toThrow(/"zebra" is no parameter of a payment\. It takes /);
    expect(seen).toEqual([]);
    await way({ zebra: undefined, idempotencyKey: undefined, beforeSign: undefined });           // the usual way to say that there is none
    expect(seen).toHaveLength(2);
  });
  it('send: a token that it cannot pay, and a chainId of another chain, are refused', async () => {
    const send = WAYS[0]![1];
    await expect(send({ tokenAddress: USDC })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(send({ chainId: 1 })).rejects.toThrow(/chainId 1 is not that of base-sepolia/);
    await send({ chainId: 84532 });
  });
  it('agent.transfer: takes chainId as the other actions do, and refuses that of another chain, from either kind of account', async () => {
    for (const a of [agent(), new CertenAgent(client, { ...key, sign, publicKeyHash: '00'.repeat(32) }, { identityId: 'i', adiUrl: ADI, keyPageUrl: `${ADI}/book/1`, accounts: { 'base-sepolia': KERNEL } })]) {
      await expect(a.transfer({ chain: 'base-sepolia', to: TO, amount: '0.001', chainId: 1 })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT', message: expect.stringMatching(/chainId 1 is not that of base-sepolia \(84532\)/) });
    }
    expect(seen).toEqual([]);
    await agent().transfer({ chain: 'base-sepolia', to: TO, amount: '0.001', chainId: 84532 });
    expect(signed).toBe(1);
  });
  it('who signs is no further approver: the hint does not say so, and a co-signer is one', async () => {
    for (const k of ['signer', 'signerUrl', 'signers']) {
      const e: any = await WAYS[0]![1]({ [k]: 'x' }).then(() => null, (x) => x);
      expect([k, e?.code, /additionalAuthorities meant/.test(e?.message)]).toEqual([k, 'INVALID_ARGUMENT', false]);
      expect(e.message).toMatch(/It takes .*sign.*signerKeyPage|Is sign\w* meant/);
    }
    for (const k of ['cosigner', 'coSigners', 'additional_signers', 'requiredSigner']) await expect(WAYS[0]![1]({ [k]: 'x' }), k).rejects.toThrow('Is additionalAuthorities meant?');
    expect(seen).toEqual([]);
  });
  it('transaction.create: a member of the intent, a leg or a call that has no meaning or no value', async () => {
    const two = [leg, { ...leg, chain: 'arbitrum-sepolia', fromAddress: undefined }];
    for (const [intent, said] of [
      [{ legs: [leg], additional_authorities: [BANK] }, /Is additionalAuthorities meant/], [{ legs: two, rollbackpolicy: 'stop' }, /Is rollbackPolicy meant/], [{ legs: two, executionMode: undefined }, /executionMode is there and undefined/],
      [{ legs: [leg], expiry: 'x' }, /Is expiresAt meant/], [{ legs: [{ ...leg, after_tx: 'ab' }] }, /Is afterTx meant/], [{ legs: [{ ...leg, afterTx: undefined }] }, /afterTx is there and undefined/],
      [{ legs: [{ chain: leg.chain, contractCall: { ...contractCall, expected_events: [] } }] }, /Is expectedEvents meant/],
    ] as const) await expect(CREATE({ intent: { adiUrl: ADI, ...intent } }), String(said)).rejects.toMatchObject({ code: 'KERNEL_INTENT_INVALID', message: expect.stringMatching(said) });
    expect(seen).toEqual([]);
    await CREATE({ intent: { adiUrl: ADI, legs: two } });
  });
  it('the opening of an account: a threshold or a last question under another name opens nothing', async () => {
    const own = { signer: { ...key, sign }, controlKeys: ['aa', 'bb', 'cc'].map((x) => x.repeat(32)) }, at = { ...own, identity: ADI, page: `${ADI}/book/1`, control: 'control' };
    const calls: [string, (more: object) => Promise<unknown>][] = [
      ['openKernelAccounts', (more) => openKernelAccounts(client, { ...own, identityId: 'i', chains: ['base-sepolia'], ...more })], ['setupKernelAccounts', (more) => setupKernelAccounts(client, { ...at, ...more })],
      ['separateKernelControl', (more) => separateKernelControl(client, { ...at, ...more })], ['warmUpKernelAccounts', (more) => warmUpKernelAccounts(client, { ...at, ...more })]];
    for (const [name, call] of calls) {
      for (const [bad, said] of [[{ controlTreshold: 2 }, /Is controlThreshold meant/], [{ before_sign: () => false }, /Is beforeSign meant/], [{ control_keys: [] }, /Is controlKeys meant/], [{ controlThreshold: null }, /controlThreshold is there and null/],
        [{ beforeSign: null }, /beforeSign is there and null/], [{ zebra: 1 }, /"zebra" is no parameter of/]] as const) {
        await expect(call(bad), `${name} ${said}`).rejects.toMatchObject({ code: 'INVALID_ARGUMENT', message: expect.stringMatching(said) });
      }
    }
    expect([seen, signed]).toEqual([[], 0]);
  });
  it('a vote that got lost is not signed as a yes', async () => {
    const vote = { accumTxHash: 'ab'.repeat(32), identity: ADI, signerUrl: `${ADI}/book/1`, publicKey: key.publicKey, sign };
    for (const bad of [{ vote: undefined }, { Vote: 'reject' }, { decision: 'reject' }, { beforeSign: null }]) await expect(client.execute.cosign({ ...vote, ...bad } as never)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    for (const bad of [{ vote: undefined }, { votes: 'reject' }, { beforeSign: () => false }]) await expect(agent().cosign({ accumTxHash: vote.accumTxHash, ...bad } as never)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(seen).toEqual([]);
  });
});

describe('a kernel intent built and written here', () => {
  const evm = { getCode: async () => '0x6080', call: async () => `0x${'07'.repeat(32)}` };
  const spec = (more: object = {}, inLeg: object = {}, inCall: object = {}) => ({ principalOrControlUrl: `${ADI}/kernel`, evm, legs: [{ chainId: 84532, kernel: KERNEL, calls: [{ target: TO, value: '1', ...inCall }], ...inLeg }], ...more }) as never;
  const write = (intent: KernelIntent, more: object = {}) => writeKernelIntent(client, { intent, identity: ADI, page: `${ADI}/book/1`, signer: { publicKey: key.publicKey, sign }, ...more });
  it('is refused with a member that it would drop', async () => {
    for (const [bad, said] of [
      [spec({ additionalAuthorities: [BANK] }), /no place for them/], [spec({ additional_authorities: [BANK] }), /"additional_authorities" is no parameter/], [spec({ Claims: {} }), /Is claims meant/], [spec({ rollbackPolicy: 'stop' }), /Is order meant/],
      [spec({ expiresAt: 'x' }), /Is notAfter meant/], [spec({ order: undefined }), /order is there and undefined/], [spec({}, { after_tx: 'ab' }), /Is afterTx meant/], [spec({}, { afterTx: undefined }), /afterTx is there and undefined/],
      [spec({}, { notafter: 5 }), /Is notAfter meant/], [spec({}, {}, { min_gas: 5 }), /Is minGas meant/], [spec({}, {}, { checkreturn: true }), /Is checkReturn meant/],
      [{ principalOrControlUrl: `${ADI}/control`, evm, legs: [{ chainId: 84532, kernel: KERNEL, ops: [{ kind: 'add', addr: TO, codeHash: `0x${'1'.repeat(64)}`, note: 'x' }] }] } as never, /"note" is no parameter of legs\[0\]\.ops\[0\]/],
    ] as const) await expect(buildKernelIntent(bad), String(said)).rejects.toMatchObject({ code: expect.stringMatching(/^KERNEL_(BUILD|HEADER)/), message: expect.stringMatching(said) });
    expect((await buildKernelIntent(spec())).kind).toBe('execute');
  });
  it('is written only when all of its header can be: no approver, order or claim is left behind', async () => {
    const intent = await buildKernelIntent(spec());
    const named = kernelIntentFromJson({ ...(kernelIntentToJson(intent) as object), header: { ...intent.header, authorities: [BANK] } });
    await expect(write(named)).rejects.toMatchObject({ code: 'KERNEL_HEADER_FORBIDDEN', message: expect.stringMatching(/authorities/) });
    for (const more of [{ order: 'stop' }, { claims: { policyHash: `0x${'c'.repeat(64)}` } }, { metadata: '0xabcd' }]) {
      await expect(write(await buildKernelIntent(spec(more)))).rejects.toMatchObject({ code: 'KERNEL_HEADER_FORBIDDEN', message: expect.stringMatching(/no place for that/) });
    }
    await expect(write(intent, { beforeSign: null })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(write(intent, { before_sign: () => false })).rejects.toThrow(/Is beforeSign meant/);
    expect([seen, signed]).toEqual([[], 0]);
    expect((await write(intent)).signedBy).toBe('principal');
  });
  it('checkKernelSigningData holds the approvers and the metadata to what was asked for', async () => {
    const body = { intent: { adiUrl: ADI, legs: [leg] }, signer_public_key: key.publicKey };
    const run = async (inHeader: string[], asked?: string[], own: object = {}) => {
      const sd = (await honestKernel(body, { approvers: inHeader })).body.signing_data;
      const { legs, items, ...rest } = await buildKernelIntent({ principalOrControlUrl: `${ADI}/kernel`, evm, legs: [{ chainId: 84532, kernel: KERNEL, calls: [{ target: TO, value: '1000000000000000' }] }] });
      return checkKernelSigningData(sd, { ...rest, legs, items, entryHash: (await entryOf(sd)), header: { ...rest.header, ...own } }, sd.transaction_hash, asked);
    };
    expect(await run([BANK, AUDIT], [AUDIT, `${BANK}/`])).toBeTruthy();
    expect(await run([])).toBeTruthy();
    await expect(run([BANK], [BANK, AUDIT])).rejects.toThrow(/without an approval that was asked for/);
    await expect(run([], [BANK])).rejects.toThrow(/authorities \(none\); asked for were .*bank.*without an approval/);
    await expect(run([BANK])).rejects.toThrow(/none were asked for$/);
    await expect(run([BANK, AUDIT], [BANK])).rejects.toThrow(/asked for were acc:\/\/bank\.acme\/book$/);
    await expect(run([BANK, BANK], [BANK])).rejects.toMatchObject({ code: 'KERNEL_HEADER_FORBIDDEN' });
    await expect(run(['acc://user@bank.acme/book'], ['acc://user@bank.acme/book'])).rejects.toMatchObject({ code: 'KERNEL_HEADER_FORBIDDEN' });
    await expect(run([], [], { metadata: '0xabcd' })).rejects.toMatchObject({ details: { rule: 'metadata' } });
  });
});
async function entryOf(sd: any): Promise<KernelIntent['entryHash']> {
  const { kernelEntryHash } = await import('../src/index.js');
  return kernelEntryHash(sd.kernel.items);
}
