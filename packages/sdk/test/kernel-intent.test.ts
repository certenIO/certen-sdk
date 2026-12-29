/**
 * Kernel intents, version 1: the builder, the signing-tool review, the status statement and the write path. No network: the EVM reader is
 * a fake, and the gateway an in-process HTTP server. FICTIONAL accounts, kernels and verifiers; no address here is a release.
 */
import { describe, it, expect } from 'vitest';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { reconstructSigning } from '@certen.io/proof-verify';
import {
  CertenClient, ed25519Signer, KERNEL_EPOCH_SELECTOR, KERNEL_MEMO, KERNEL_MOMENT_SENSITIVE, buildKernelIntent, decodeKernelIntent,
  encodeKernelHeader, kernelEntryHash, kernelIntentFromJson, kernelIntentToJson, kernelReviewRefuses, kernelTxHash, parseKernelIndex,
  parseKernelIntentStatement, parseKernelLegReasons, reviewKernelIntent, summarizeKernelLegs, writeKernelIntent, kernelKeccak, openKernelIntent,
  kernelEvmReaderFromRpc, type KernelEvmReader, type KernelIntent, type KernelReleaseList, type KernelReviewFinding,
} from '../src/index.js';
import { toNobody } from './helpers/kernel-pending.js';

const NOW = 1_800_000_000;
const PRINCIPAL = 'acc://harbor.acme/intents';
const CONTROL = 'acc://harbor.acme/control';
const K1 = '0x' + '1a'.repeat(20);
const K2 = '0x' + '2b'.repeat(20);
const SEPOLIA = 11155111n;
const BASE = 84532n;
const EPOCH = '0x' + 'e0'.repeat(32);
const VERIFIER_V = '0x' + 'c1'.repeat(20);
const VERIFIER_V_CODE = '0x' + 'd1'.repeat(32);
const VERIFIER_A = '0x' + 'c2'.repeat(20);
const VERIFIER_A_CODE = '0x' + 'd2'.repeat(32);
const RECIPIENT = '0x' + '77'.repeat(20);

function fakeEvm(deployed: string[] = [`${SEPOLIA}:${K1}`, `${BASE}:${K1}`, `${SEPOLIA}:${K2}`]) {
  const calls: string[] = [];
  const evm: KernelEvmReader = {
    async getCode(chainId, address) { calls.push(`code ${chainId}:${address}`); return deployed.includes(`${chainId}:${address}`) ? '0x6080' : '0x'; },
    async call(chainId, to, data) { calls.push(`call ${chainId}:${to}:${data}`); return deployed.includes(`${chainId}:${to}`) && data === KERNEL_EPOCH_SELECTOR ? EPOCH : '0x'; },
  };
  return { evm, calls };
}

const pay = (over: Record<string, unknown> = {}) => buildKernelIntent({
  principalOrControlUrl: PRINCIPAL, evm: fakeEvm().evm, now: NOW,
  legs: [{ chainId: SEPOLIA, kernel: K1, calls: [{ target: RECIPIENT, value: 10n ** 15n }] }],
  ...over,
});
const release: KernelReleaseList = {
  kernelCreationHash: '0x' + 'aa'.repeat(32),
  chains: { [SEPOLIA.toString()]: { verifiers: [{ address: VERIFIER_V, codeHash: VERIFIER_V_CODE, name: 'V1' }, { address: VERIFIER_A, codeHash: VERIFIER_A_CODE, name: 'A', partition: 'BVN1' }], somebodySigns: [VERIFIER_V] } },
};
const rules = (f: KernelReviewFinding[]) => f.map((x) => `${x.rule}:${x.level}`);

describe('buildKernelIntent', () => {
  it('builds [index, payload] with the memo, no forbidden header, WriteToState off, the default window and call defaults', async () => {
    const { evm, calls } = fakeEvm();
    const intent = await buildKernelIntent({ principalOrControlUrl: PRINCIPAL, evm, now: NOW, legs: [{ chainId: SEPOLIA, kernel: K1, calls: [{ target: RECIPIENT, value: 1n }] }] });
    expect(intent.header).toEqual({ principal: PRINCIPAL, memo: KERNEL_MEMO });
    expect(intent.writeToState).toBe(false);
    expect(intent.kind).toBe('execute');
    expect(intent.items).toHaveLength(2);
    expect(intent.items[0]).toBe(intent.index);
    const [leg] = parseKernelIndex(intent.index);
    expect(leg).toMatchObject({ chainId: SEPOLIA, kernel: K1, kind: 1, epoch: EPOCH, notBefore: BigInt(NOW - 60), notAfter: BigInt(NOW + 86400), afterTx: '0x' + '00'.repeat(32) });
    expect(leg!.payloadHash).toBe(kernelKeccak(Buffer.from(intent.items[1]!.slice(2), 'hex')));
    expect(intent.legs[0]!.calls).toEqual([{ target: RECIPIENT, value: 1n, data: '0x', minGas: 50000n, checkReturn: true, explicit: { minGas: false, checkReturn: false } }]);
    expect(intent.entryHash).toBe(kernelEntryHash(intent.items));
    // code first, then epoch() by eth_call
    expect(calls).toEqual([`code ${SEPOLIA}:${K1}`, `call ${SEPOLIA}:${K1}:${KERNEL_EPOCH_SELECTOR}`]);
    expect(KERNEL_EPOCH_SELECTOR).toBe('0x900cf0cf');
  });
  it('several legs, one per (chain, kernel); afterTx carried', async () => {
    const after = '0x' + '5e'.repeat(32);
    const intent = await pay({ legs: [
      { chainId: SEPOLIA, kernel: K1, calls: [{ target: RECIPIENT }], afterTx: after },
      { chainId: BASE, kernel: K1, calls: [{ target: RECIPIENT }] },
      { chainId: SEPOLIA, kernel: K2, calls: [{ target: RECIPIENT }] },
    ] });
    expect(intent.items).toHaveLength(4);
    expect(parseKernelIndex(intent.index).map((g) => [g.chainId, g.kernel, g.afterTx])).toEqual([[SEPOLIA, K1, after], [BASE, K1, '0x' + '00'.repeat(32)], [SEPOLIA, K2, '0x' + '00'.repeat(32)]]);
  });
  it('a control intent: one leg of kind 2 with the ops and salt', async () => {
    const intent = await buildKernelIntent({ principalOrControlUrl: CONTROL, evm: fakeEvm().evm, now: NOW, legs: [{ chainId: SEPOLIA, kernel: K1, ops: [{ kind: 'add', addr: VERIFIER_A, codeHash: VERIFIER_A_CODE }], salt: '0x' + '01'.repeat(32) }] });
    expect(intent.kind).toBe('control');
    expect(intent.legs[0]).toMatchObject({ kind: 2, ops: [{ kind: 1, addr: VERIFIER_A, codeHash: VERIFIER_A_CODE }], salt: '0x' + '01'.repeat(32) });
  });
  it('WriteToState on request, and metadata', async () => {
    const intent = await pay({ writeToState: true, metadata: '0xabcd' });
    expect(intent.writeToState).toBe(true);
    expect(intent.header.metadata).toBe('0xabcd');
  });
  it('refuses a leg whose kernel has no code, and reads no epoch for it', async () => {
    const { evm, calls } = fakeEvm([]);
    await expect(buildKernelIntent({ principalOrControlUrl: PRINCIPAL, evm, now: NOW, legs: [{ chainId: SEPOLIA, kernel: K1, calls: [{ target: RECIPIENT }] }] }))
      .rejects.toMatchObject({ code: 'KERNEL_NOT_DEPLOYED', details: { rule: 'kernel_no_code' } });
    expect(calls.some((c) => c.startsWith('call'))).toBe(false);
  });
  it('refuses an epoch that is not one word', async () => {
    const evm: KernelEvmReader = { getCode: async () => '0x60', call: async () => '0x1234' };
    await expect(pay({ evm })).rejects.toMatchObject({ code: 'KERNEL_EPOCH_UNREADABLE' });
  });
  for (const field of ['expire', 'holdUntil', 'authorities', 'additionalAuthorities', 'hashLock', 'expiresAt', 'field9']) {
    it(`refuses a header carrying ${field} (D-2)`, async () => {
      await expect(pay({ header: { [field]: field === 'authorities' ? ['acc://x.acme/book'] : 1 } })).rejects.toMatchObject({ code: 'KERNEL_HEADER_FORBIDDEN', details: { rule: 'D-2' } });
    });
  }
  it('refuses another memo', async () => {
    await expect(pay({ header: { memo: 'CERTEN_INTENT' } })).rejects.toMatchObject({ code: 'KERNEL_HEADER_FORBIDDEN' });
  });
  it('refuses a window already past, inverted, or longer than 7 days', async () => {
    await expect(pay({ notBefore: NOW - 7200, notAfter: NOW - 1 })).rejects.toMatchObject({ code: 'KERNEL_WINDOW_INVALID', details: { rule: 'window' } });
    await expect(pay({ notBefore: NOW + 100, notAfter: NOW + 50 })).rejects.toMatchObject({ code: 'KERNEL_WINDOW_INVALID', details: { rule: 'window_order' } });
    await expect(pay({ notBefore: NOW, notAfter: NOW + 7 * 86400 + 1 })).rejects.toMatchObject({ code: 'KERNEL_WINDOW_INVALID', details: { rule: 'window_too_long' } });
  });
  it('refuses index-rule breaches: duplicate pair, control in company, 17 legs', async () => {
    await expect(pay({ legs: [{ chainId: SEPOLIA, kernel: K1, calls: [{ target: RECIPIENT }] }, { chainId: SEPOLIA, kernel: K1, calls: [{ target: RECIPIENT }] }] }))
      .rejects.toMatchObject({ code: 'KERNEL_INDEX_INVALID', details: { rule: 'duplicate_pair' } });
    await expect(pay({ legs: [{ chainId: SEPOLIA, kernel: K1, ops: [] }, { chainId: BASE, kernel: K1, calls: [{ target: RECIPIENT }] }] }))
      .rejects.toMatchObject({ code: 'KERNEL_INDEX_INVALID', details: { rule: 'control_not_alone' } });
    const many = Array.from({ length: 17 }, (_, i) => `${1000 + i}:${K1}`);
    await expect(buildKernelIntent({ principalOrControlUrl: PRINCIPAL, evm: fakeEvm(many).evm, now: NOW, legs: Array.from({ length: 17 }, (_, i) => ({ chainId: 1000 + i, kernel: K1, calls: [{ target: RECIPIENT }] })) }))
      .rejects.toMatchObject({ code: 'KERNEL_INDEX_INVALID', details: { rule: 'count' } });
  });
  it('refuses a URL outside the kernel grammar, an empty batch, too many ops, a bad self-call', async () => {
    await expect(pay({ principalOrControlUrl: 'acc://Harbor.acme/intents' })).rejects.toMatchObject({ code: 'KERNEL_URL_INVALID' });
    await expect(pay({ legs: [{ chainId: SEPOLIA, kernel: K1, calls: [] }] })).rejects.toMatchObject({ code: 'KERNEL_BUILD_INVALID' });
    await expect(pay({ legs: [{ chainId: SEPOLIA, kernel: K1, ops: Array.from({ length: 5 }, () => ({ kind: 2, addr: VERIFIER_V })) }] })).rejects.toMatchObject({ code: 'KERNEL_BUILD_INVALID' });
    await expect(pay({ legs: [{ chainId: SEPOLIA, kernel: K1, calls: [{ target: K1, data: '0x12345678' }] }] })).rejects.toMatchObject({ code: 'KERNEL_BUILD_INVALID', details: { rule: 'self_call' } });
  });
  it('refuses a call to the zero address: the kernel lets it through, and the coin is gone', async () => {
    const zero = '0x' + '00'.repeat(20);
    for (const call of [{ target: zero, value: 1n }, { target: zero, data: '0x12345678' }]) {
      await expect(pay({ legs: [{ chainId: SEPOLIA, kernel: K1, calls: [{ target: RECIPIENT, value: 1n }, call] }] })).rejects
        .toMatchObject({ code: 'KERNEL_BUILD_INVALID', message: expect.stringContaining('legs[0].calls[1].target must not be the zero address'), details: { rule: 'zero_target' } });
    }
  });
  it('a token transfer or approval cannot be built without checkReturn; any other call can (VR C04-A4, KERNEL_SPEC 1.5)', async () => {
    const sel = (s: string) => kernelKeccak(new TextEncoder().encode(s)).slice(0, 10);
    const build = (data: string, checkReturn?: boolean) => pay({ legs: [{ chainId: SEPOLIA, kernel: K1, calls: [{ target: RECIPIENT, value: 1n }, { target: RECIPIENT, data, ...(checkReturn === undefined ? {} : { checkReturn }) }] }] });
    for (const signature of ['transfer(address,uint256)', 'transferFrom(address,address,uint256)', 'approve(address,uint256)', 'increaseAllowance(address,uint256)', 'decreaseAllowance(address,uint256)', 'increaseApproval(address,uint256)', 'decreaseApproval(address,uint256)']) {
      const data = sel(signature) + '00'.repeat(96);
      for (const written of [data, '0x' + data.slice(2).toUpperCase()]) {
        await expect(build(written, false), signature).rejects.toMatchObject({ code: 'KERNEL_BUILD_INVALID', message: expect.stringContaining(`legs[0].calls[1].checkReturn must not be false for ${signature}`), details: { rule: 'token_check_return' } });
      }
      for (const given of [undefined, true]) expect((await build(data, given)).legs[0]!.calls![1]!.checkReturn, signature).toBe(true);
    }
    // One that answers with a number would be undone by checkReturn, so there it can be turned off.
    expect((await build(sel('deposit(uint256,address)') + '00'.repeat(64), false)).legs[0]!.calls![1]!.checkReturn).toBe(false);
  });
  it('a self-call approveHash gets minGas 0 and checkReturn false', async () => {
    const data = '0x' + Buffer.from(kernelKeccak(new TextEncoder().encode('approveHash(bytes32,address,uint64)')).slice(2, 10), 'hex').toString('hex') + '00'.repeat(96);
    const intent = await pay({ legs: [{ chainId: SEPOLIA, kernel: K1, calls: [{ target: K1, data }] }] });
    expect(intent.legs[0]!.calls![0]).toMatchObject({ minGas: 0n, checkReturn: false });
  });
  it('round-trips through JSON and through the bytes', async () => {
    const intent = await pay();
    const back = kernelIntentFromJson(JSON.parse(JSON.stringify(kernelIntentToJson(intent))));
    expect(back.items).toEqual(intent.items);
    expect(back.legs[0]!.calls![0]!.explicit).toEqual({ minGas: false, checkReturn: false });
    expect(decodeKernelIntent({ account: intent.account, items: intent.items }).legs[0]!.payloadHash).toBe(intent.legs[0]!.payloadHash);
  });
});

describe('reviewKernelIntent: every rule fires, and does not fire', () => {
  it('a payment to the zero address from elsewhere is read whole, and refused by name', async () => {
    const read = decodeKernelIntent({ account: PRINCIPAL, items: toNobody((await pay()).items, RECIPIENT) });
    expect(read.legs[0]!.calls).toMatchObject([{ target: '0x' + '00'.repeat(20), value: 10n ** 15n }]);
    expect(reviewKernelIntent(read, { now: NOW, release }).filter((f) => f.level === 'refuse')).toEqual([{ rule: 'zero_target', level: 'refuse', leg: 0, call: 0, message: expect.stringMatching(/zero address.*1000000000000000 wei.*nobody/) }]);
  });

  it('a plain payment with a release list and room in the window: no finding', async () => {
    expect(reviewKernelIntent(await pay(), { now: NOW, release })).toEqual([]);
  });
  it('release_list_missing: warn for EXECUTE, refuse for CONTROL', async () => {
    expect(rules(reviewKernelIntent(await pay(), { now: NOW }))).toEqual(['release_list_missing:warn']);
    const ctl = await buildKernelIntent({ principalOrControlUrl: CONTROL, evm: fakeEvm().evm, now: NOW, legs: [{ chainId: SEPOLIA, kernel: K1, ops: [{ kind: 'remove', addr: VERIFIER_V }] }] });
    expect(rules(reviewKernelIntent(ctl, { now: NOW }))).toContain('release_list_missing:refuse');
  });
  it('control_change: shown for every control intent, with table 3.4 and the resulting set when the current set is known', async () => {
    const ctl = await buildKernelIntent({ principalOrControlUrl: CONTROL, evm: fakeEvm().evm, now: NOW, legs: [{ chainId: SEPOLIA, kernel: K1, ops: [{ kind: 'add', addr: VERIFIER_A, codeHash: VERIFIER_A_CODE }] }] });
    const f = reviewKernelIntent(ctl, { now: NOW, release, partition: 'BVN1', paymentPartition: 'BVN1', currentVerifiers: { [`${SEPOLIA}:${K1}`]: [VERIFIER_V, '0x' + '00'.repeat(20)] } });
    expect(rules(f)).toEqual(['control_change:warn']);
    expect(f[0]!.message).toContain('Resulting set: {V1, A}');
    expect(f[0]!.message).toContain('row "A + V"');
    expect(f[0]!.message).toContain('Table 3.4');
    expect(rules(reviewKernelIntent(await pay(), { now: NOW, release }))).not.toContain('control_change:warn');
  });
  it('verifier_not_released: an added verifier whose address or code hash is not on the list refuses; one on it does not', async () => {
    const build = (addr: string, codeHash: string) => buildKernelIntent({ principalOrControlUrl: CONTROL, evm: fakeEvm().evm, now: NOW, legs: [{ chainId: SEPOLIA, kernel: K1, ops: [{ kind: 'add', addr, codeHash }] }] });
    expect(rules(reviewKernelIntent(await build('0x' + 'c9'.repeat(20), VERIFIER_A_CODE), { now: NOW, release }))).toContain('verifier_not_released:refuse');
    expect(rules(reviewKernelIntent(await build(VERIFIER_A, '0x' + 'd9'.repeat(32)), { now: NOW, release }))).toContain('verifier_not_released:refuse');
    // the list is per chain: the same verifier on another chain is not released
    const other = await buildKernelIntent({ principalOrControlUrl: CONTROL, evm: fakeEvm().evm, now: NOW, legs: [{ chainId: BASE, kernel: K1, ops: [{ kind: 'add', addr: VERIFIER_A, codeHash: VERIFIER_A_CODE }] }] });
    expect(rules(reviewKernelIntent(other, { now: NOW, release }))).toContain('verifier_not_released:refuse');
    expect(rules(reviewKernelIntent(await build(VERIFIER_A, VERIFIER_A_CODE), { now: NOW, release }))).not.toContain('verifier_not_released:refuse');
  });
  it('call_defaults: minGas 0 or checkReturn false warns unless set explicitly', async () => {
    const intent = await pay({ legs: [{ chainId: SEPOLIA, kernel: K1, calls: [{ target: RECIPIENT, minGas: 0, checkReturn: false }] }] });
    expect(rules(reviewKernelIntent(intent, { now: NOW, release }))).toEqual([]);
    // the same bytes without the building tool's marks (e.g. decoded from an entry someone else built)
    const bare = decodeKernelIntent({ account: intent.account, items: intent.items, header: intent.header });
    const f = reviewKernelIntent(bare, { now: NOW, release });
    expect(rules(f)).toEqual(['call_defaults:warn']);
    expect(f[0]!.message).toContain('minGas 0 and checkReturn false');
  });
  it('account_busy: an open write on the account or a pending authority change warns; neither does not', async () => {
    const ctl = await buildKernelIntent({ principalOrControlUrl: CONTROL, evm: fakeEvm().evm, now: NOW, legs: [{ chainId: SEPOLIA, kernel: K1, ops: [{ kind: 'remove', addr: VERIFIER_A }] }] });
    expect(rules(reviewKernelIntent(ctl, { now: NOW, release, openWritesOnAccount: [{ txHash: 'ab'.repeat(32) }] }))).toContain('account_busy:warn');
    expect(rules(reviewKernelIntent(ctl, { now: NOW, release, authorityChangePending: true }))).toContain('account_busy:warn');
    expect(rules(reviewKernelIntent(ctl, { now: NOW, release, openWritesOnAccount: [], authorityChangePending: false }))).not.toContain('account_busy:warn');
  });
  it('control_pending: another control intent pending for the same kernel warns; for another kernel it does not', async () => {
    const ctl = await buildKernelIntent({ principalOrControlUrl: CONTROL, evm: fakeEvm().evm, now: NOW, legs: [{ chainId: SEPOLIA, kernel: K1, ops: [{ kind: 'remove', addr: VERIFIER_A }] }] });
    expect(rules(reviewKernelIntent(ctl, { now: NOW, release, pendingControlIntents: [{ chainId: 11155111, kernel: K1.toUpperCase().replace('0X', '0x') }] }))).toContain('control_pending:warn');
    expect(rules(reviewKernelIntent(ctl, { now: NOW, release, pendingControlIntents: [{ chainId: 11155111, kernel: K2 }] }))).not.toContain('control_pending:warn');
  });
  it('moment_sensitive: an approve, a swap with no min-out; not a revoke-to-zero or a bounded swap', async () => {
    const row = (sig: string) => KERNEL_MOMENT_SENSITIVE.find((r) => r.signature === sig)!.selector.slice(2);
    const w = (x: bigint | string) => (typeof x === 'string' ? x.replace(/^0x/, '').padStart(64, '0') : x.toString(16).padStart(64, '0'));
    const one = async (data: string) => rules(reviewKernelIntent(await pay({ legs: [{ chainId: SEPOLIA, kernel: K1, calls: [{ target: RECIPIENT, data }] }] }), { now: NOW, release }));
    expect(await one('0x' + row('approve(address,uint256)') + w(RECIPIENT) + w(5n))).toEqual(['moment_sensitive:warn']);
    expect(await one('0x' + row('approve(address,uint256)') + w(RECIPIENT) + w(0n))).toEqual([]);
    const swap = (minOut: bigint) => '0x' + row('swapExactTokensForTokens(uint256,uint256,address[],address,uint256)') + w(100n) + w(minOut) + w(0xa0n) + w(RECIPIENT) + w(BigInt(NOW)) + w(0n);
    expect(await one(swap(0n))).toEqual(['moment_sensitive:warn']);
    expect(await one(swap(95n))).toEqual([]);
    expect(await one('0xa9059cbb' + w(RECIPIENT) + w(5n))).toEqual([]);
    // the selectors are the keccak of their signatures
    for (const r of KERNEL_MOMENT_SENSITIVE) expect(r.selector).toBe(kernelKeccak(new TextEncoder().encode(r.signature)).slice(0, 10));
    expect(KERNEL_MOMENT_SENSITIVE.find((r) => r.signature === 'approve(address,uint256)')!.selector).toBe('0x095ea7b3');
  });
  it('control_authorities_equal: warns when equal, not when different', async () => {
    const ctl = await buildKernelIntent({ principalOrControlUrl: CONTROL, evm: fakeEvm().evm, now: NOW, legs: [{ chainId: SEPOLIA, kernel: K1, ops: [{ kind: 'remove', addr: VERIFIER_A }] }] });
    expect(rules(reviewKernelIntent(ctl, { now: NOW, release, authorities: { principal: ['acc://harbor.acme/book'], control: ['ACC://harbor.acme/book/'] } }))).toContain('control_authorities_equal:warn');
    expect(rules(reviewKernelIntent(ctl, { now: NOW, release, authorities: { principal: ['acc://harbor.acme/book'], control: ['acc://harbor.acme/control-book'] } }))).not.toContain('control_authorities_equal:warn');
  });
  it('kernel_no_code: warns on display when the kernel is known to hold no code', async () => {
    const intent = await pay();
    expect(rules(reviewKernelIntent(intent, { now: NOW, release, kernelHasCode: { [`${SEPOLIA}:${K1}`]: false } }))).toEqual(['kernel_no_code:warn']);
    expect(rules(reviewKernelIntent(intent, { now: NOW, release, kernelHasCode: { [`${SEPOLIA}:${K1}`]: true } }))).toEqual([]);
  });
  it('window: under 1 h left warns; at or after notAfter refuses', async () => {
    const intent = await pay();
    const end = NOW + 86400;
    expect(rules(reviewKernelIntent(intent, { now: end - 3601, release }))).toEqual([]);
    expect(rules(reviewKernelIntent(intent, { now: end - 3599, release }))).toEqual(['window:warn']);
    expect(rules(reviewKernelIntent(intent, { now: end, release }))).toEqual(['window:refuse']);
  });
  it('header_forbidden: a header carrying expire, holdUntil or further authorities that no proof reads refuses; well-formed ones pass', async () => {
    const intent = await pay();
    for (const extra of [{ expire: { atTime: 'x' } }, { holdUntil: { minorBlock: 5 } }, { authorities: ['x.acme/book'] }, { authorities: 'acc://x.acme/book' }, { authorities: Array(17).fill('acc://x.acme/book') }]) {
      expect(rules(reviewKernelIntent({ ...intent, header: { ...intent.header, ...extra } } as KernelIntent, { now: NOW, release }))).toEqual(['header_forbidden:refuse']);
    }
    expect(rules(reviewKernelIntent({ ...intent, header: { ...intent.header, authorities: ['acc://x.acme/book'] } } as KernelIntent, { now: NOW, release }))).toEqual([]);
  });
  it('index_rules: a broken index, a payload not matching its hash, a missing item, a payload that is not the leg\'s', async () => {
    const intent = await pay();
    const idx = intent.items[0]!;
    const badIndex = idx.slice(0, 2 + 64 * 2) + '00'.repeat(31) + '02' + idx.slice(2 + 96 * 2); // version 2
    const cases: KernelIntent[] = [
      { ...intent, index: badIndex, items: [badIndex, intent.items[1]!] },
      { ...intent, items: [idx, intent.items[1]! + '00'] },
      { ...intent, items: [idx] },
      { ...intent, items: [idx, intent.items[1]!, '0x00'] },
      { ...intent, legs: [{ ...intent.legs[0]!, payload: '0x00' }] },
    ];
    for (const c of cases) {
      const f = reviewKernelIntent(c, { now: NOW, release });
      expect(rules(f)).toEqual(['index_rules:refuse']);
      expect(kernelReviewRefuses(f)).toBe(true);
    }
  });
});

describe('outcomes (INTENT_WIRE section 4)', () => {
  it('summarizes legs per the lifecycle table', () => {
    expect(summarizeKernelLegs([{ state: 'certifying' }, { state: 'settled' }])).toEqual({ status: 'in_process' });
    expect(summarizeKernelLegs([{ state: 'settling' }, { state: 'settled' }])).toEqual({ status: 'settling' });
    expect(summarizeKernelLegs([{ state: 'settled' }, { state: 'settled' }])).toEqual({ status: 'complete' });
    expect(summarizeKernelLegs([{ state: 'refused', reason: 'kernel_rule:D-7: empty authority list' }, { state: 'refused', reason: 'kernel_rule:D-2: x' }]))
      .toEqual({ status: 'failed', failure_class: 'refused', error_message: 'kernel_rule:D-7: empty authority list' });
    expect(summarizeKernelLegs([{ state: 'expired', reason: 'window_passed' }, { state: 'refused', reason: 'kernel_rule:D-8: late' }]))
      .toEqual({ status: 'expired', error_message: 'kernel_expired: leg0=window_passed; leg1=kernel_rule:D-8: late' });
    expect(summarizeKernelLegs([{ state: 'settled' }, { state: 'expired', reason: 'epoch_moved' }])).toEqual({ status: 'complete_partial', error_message: 'leg1=epoch_moved' });
  });
  it('reads the bridge statement: expired, settled with legs named (partial), settled alone (complete), unknown', () => {
    const e = parseKernelIntentStatement({ status: 'expired', error_message: 'kernel_expired: leg0=window_passed; leg1=executed_after_window' });
    expect(e).toMatchObject({ lifecycle: 'expired', terminal: true, legs: [{ leg: 'leg0', reason: 'window_passed', state: 'expired' }, { leg: 'leg1', reason: 'executed_after_window', state: 'expired' }] });
    expect(parseKernelIntentStatement({ status: 'settled', reason: 'leg1=after_tx_unused; leg2=kernel_rule:D-7: every authority disabled' }))
      .toMatchObject({ lifecycle: 'complete_partial', terminal: true, legs: [{ state: 'expired' }, { state: 'refused', reason: 'kernel_rule:D-7: every authority disabled' }] });
    expect(parseKernelIntentStatement({ status: 'settled' })).toMatchObject({ lifecycle: 'complete', terminal: true, legs: [] });
    expect(parseKernelIntentStatement({ status: 'complete_partial', error_message: 'leg0=epoch_moved' })).toMatchObject({ lifecycle: 'complete_partial' });
    expect(parseKernelIntentStatement({ status: 'failed', error_message: 'kernel_rule:D-9: principal text' })).toMatchObject({ lifecycle: 'failed', terminal: true });
    expect(parseKernelIntentStatement({ status: 'settling' })).toMatchObject({ lifecycle: 'settling', terminal: false });
    expect(parseKernelIntentStatement({ status: 'in_process' })).toMatchObject({ lifecycle: 'in_process', terminal: false });
    expect(parseKernelIntentStatement({ status: 'something_new' })).toMatchObject({ lifecycle: 'unknown', terminal: false });
    expect(parseKernelLegReasons('leg0=mystery')).toEqual([{ leg: 'leg0', reason: 'mystery', state: 'unknown' }]);
  });
});

// ── the write path: governance write_data, checked, then signed ──────────────────────────────────────────

interface Req { method: string; path: string; body?: any }
async function gateway(handler: (e: Req) => { status?: number; body?: unknown }) {
  const seen: Req[] = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const entry: Req = { method: req.method ?? 'GET', path: (req.url ?? '').split('?')[0]!, body: raw ? JSON.parse(raw) : undefined };
    seen.push(entry);
    const out = handler(entry);
    res.writeHead(out.status ?? 200, { 'content-type': 'application/json' }).end(JSON.stringify(out.body ?? {}));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { seen, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}
const clientFor = (url: string) => new CertenClient({ apiKey: 'ck_live_test', baseUrl: url, maxRetries: 0 });

/** A gateway that answers write_data with a transaction carrying `header` extras (hashed honestly, so only the content checks can catch them). */
function writeAnswer(e: Req, headerExtra: Record<string, unknown> = {}) {
  const op = e.body.operations[0];
  const metadata = { type: 'ed25519', public_key: e.body.signer_public_key, signer: e.body.signer_key_page, signer_version: 1, timestamp_us: 1790000000000000 };
  const transaction = { header: { principal: op.account_url, ...headerExtra }, body: { type: 'writeData', entry: { type: 'doubleHash', data: op.entries } } };
  const r = reconstructSigning(transaction, metadata);
  return { status: 201, body: { governance_op_id: 'gov-k', status: 'pending_signature', signing_data: { transaction_hash: r.transactionHash, hash_to_sign: r.hashToSign, transaction: { ...transaction, header: { ...transaction.header, initiator: r.signatureMetadataHash } }, signature_metadata: metadata } } };
}

describe('writeKernelIntent', () => {
  it('sends the items as one write_data, checks the returned transaction, signs, and returns the tx hash', async () => {
    const intent = await pay();
    const key = ed25519Signer();
    let txHash = '';
    const gw = await gateway((e) => {
      if (e.path === '/v1/governance') { const a = writeAnswer(e, { memo: KERNEL_MEMO }); txHash = (a.body.signing_data as { transaction_hash: string }).transaction_hash; return a; }
      if (e.path.endsWith('/signature')) return { body: { status: 'completed' } };
      return { status: 404 };
    });
    try {
      const r = await writeKernelIntent(clientFor(gw.url), { intent, identity: 'acc://harbor.acme', page: 'acc://harbor.acme/book/1', signer: key, review: { now: NOW, release, partition: 'BVN1' } });
      const create = gw.seen.find((e) => e.path === '/v1/governance')!;
      expect(create.body.operations).toEqual([{ type: 'write_data', account_url: PRINCIPAL, entries: intent.items.map((h) => h.slice(2)) }]);
      expect(r).toMatchObject({ signedBy: 'principal', memo: KERNEL_MEMO, writeToState: false, findings: [] });
      expect(r.txHash).toBe(txHash);
      expect(gw.seen.filter((e) => e.path.endsWith('/signature'))).toHaveLength(1);
    } finally { gw.close(); }
  });
  it('an order of the legs, claims or metadata of one\'s own are not left behind: nothing is sent', async () => {
    const legs = [{ chainId: SEPOLIA, kernel: K1, calls: [{ target: RECIPIENT, value: 1n }] }, { chainId: BASE, kernel: K1, calls: [{ target: RECIPIENT, value: 1n }] }];
    const asked: string[] = [], gw = await gateway((e) => (e.path === '/v1/governance' ? writeAnswer(e) : { body: { status: 'completed' } }));
    try {
      for (const more of [{ order: 'stop' as const, legs, notAfter: NOW + 86_400 }, { claims: { policyHash: `0x${'c'.repeat(64)}` } }, { metadata: '0xabcd' }]) {
        const intent = kernelIntentFromJson(JSON.parse(JSON.stringify(kernelIntentToJson(await pay(more as never)))));
        expect(intent.header.metadata).toBeDefined();
        const a = { intent, identity: 'acc://harbor.acme', page: 'acc://harbor.acme/book/1', signer: ed25519Signer(), review: { now: NOW, release, partition: 'BVN1' } };
        await expect(writeKernelIntent(clientFor(gw.url), { ...a, beforeSign: () => { asked.push('asked'); return true; } })).rejects.toMatchObject({ code: 'KERNEL_HEADER_FORBIDDEN', message: expect.stringMatching(/would run without.*Nothing was sent/) });
        await expect(openKernelIntent(clientFor(gw.url), { ...a, signerPublicKey: a.signer.publicKey })).rejects.toMatchObject({ code: 'KERNEL_HEADER_FORBIDDEN' });
      }
      expect([gw.seen, asked]).toEqual([[], []]);
    } finally { gw.close(); }
  });
  it('a transaction with a deadline (Expire) gets no signature', async () => {
    const intent = await pay();
    const gw = await gateway((e) => (e.path === '/v1/governance' ? writeAnswer(e, { expire: { atTime: '2027-01-01T00:00:00Z' } }) : { body: {} }));
    try {
      await expect(writeKernelIntent(clientFor(gw.url), { intent, identity: 'acc://harbor.acme', page: 'acc://harbor.acme/book/1', signer: ed25519Signer(), review: { now: NOW, release, partition: 'BVN1' } }))
        .rejects.toMatchObject({ code: 'KERNEL_HEADER_FORBIDDEN' });
      expect(gw.seen.filter((e) => e.path.endsWith('/signature'))).toHaveLength(0);
    } finally { gw.close(); }
  });
  it.each(['a payment', 'a change of verifiers'])('%s from an account of 29 characters: signed with the memo, refused without it', async (what) => {
    const url = 'acc://harbor.acme/kernel-main';
    expect(url).toHaveLength(29);
    const intent = what === 'a payment' ? await pay({ principalOrControlUrl: url })
      : await buildKernelIntent({ principalOrControlUrl: url, evm: fakeEvm().evm, now: NOW, legs: [{ chainId: SEPOLIA, kernel: K1, ops: [{ kind: 'add', addr: VERIFIER_A, codeHash: VERIFIER_A_CODE }], salt: '0x' + '01'.repeat(32) }] });
    for (const memo of [KERNEL_MEMO, undefined]) {
      const gw = await gateway((e) => (e.path === '/v1/governance' ? writeAnswer(e, memo ? { memo } : {}) : { body: { status: 'completed' } }));
      try {
        const done = writeKernelIntent(clientFor(gw.url), { intent, identity: 'acc://harbor.acme', page: 'acc://harbor.acme/book/1', signer: ed25519Signer(), review: { now: NOW, release, partition: 'BVN1' } });
        if (memo) expect(await done).toMatchObject({ memo, signedBy: 'principal' });
        else await expect(done).rejects.toMatchObject({ code: 'KERNEL_HEADER_FORBIDDEN', message: expect.stringMatching(/exactly 64 bytes.*Nothing was signed/) });
        expect(gw.seen.filter((e) => e.path.endsWith('/signature'))).toHaveLength(memo ? 1 : 0);
      } finally { gw.close(); }
    }
  });
  it('asks before anything reaches the gateway, with the changes of a CONTROL in plain words, and signs only after a yes', async () => {
    const intent = await buildKernelIntent({ principalOrControlUrl: CONTROL, evm: fakeEvm().evm, now: NOW, legs: [{ chainId: SEPOLIA, kernel: K1, ops: [{ kind: 'add', addr: VERIFIER_A, codeHash: VERIFIER_A_CODE }, { kind: 'remove', addr: VERIFIER_V }], salt: '0x' + '01'.repeat(32) }] });
    for (const yes of [false, true]) {
      const gw = await gateway((e) => (e.path === '/v1/governance' ? writeAnswer(e, { memo: KERNEL_MEMO }) : { body: { status: 'submitted' } }));
      try {
        const seen: string[] = [];
        const key = ed25519Signer();
        const done = writeKernelIntent(clientFor(gw.url), {
          intent, identity: 'acc://harbor.acme', page: 'acc://harbor.acme/book/1', signer: { publicKey: key.publicKey, sign: async (h) => key.sign(h) }, review: { now: NOW, release, partition: 'BVN1' },
          beforeSign: async (x) => { expect(gw.seen).toEqual([]); seen.push(...x.text); expect(x.findings.map((f) => f.rule)).toContain('control_change'); return yes; },
        });
        if (yes) expect(await done).toMatchObject({ signedBy: 'principal', status: 'submitted' });
        else await expect(done).rejects.toMatchObject({ code: 'SIGNING_DECLINED' });
        expect(gw.seen.map((e) => e.path)).toEqual(yes ? ['/v1/governance', '/v1/governance/gov-k/signature'] : []);
        if (yes) expect(gw.seen[1]!.body.signature).toMatch(/^[0-9a-f]{128}$/);
        expect(seen.join('\n')).toMatch(new RegExp(`who can move what kernel account ${K1} holds is changed[^]*add verifier ${VERIFIER_A} \\(A\\)[^]*remove verifier ${VERIFIER_V} \\(V1\\)`));
      } finally { gw.close(); }
    }
  });
  it('says what a CONTROL voids before the key signs, and signs only after a yes to that', async () => {
    const intent = await buildKernelIntent({ principalOrControlUrl: CONTROL, evm: fakeEvm().evm, now: NOW, legs: [{ chainId: SEPOLIA, kernel: K1, ops: [{ kind: 'add', addr: VERIFIER_A, codeHash: VERIFIER_A_CODE }], salt: '0x' + '01'.repeat(32) }] });
    const open = '0a'.repeat(32);
    const voids = (more: object = {}) => ({ as_of: 'x', chain_id: Number(SEPOLIA), kernel: K1.toLowerCase(), payments: [{ tx_hash: open }], approvals: { voided: 'all', listed: false }, message: 'm', ...more });
    for (const [said, yes, payments, words] of [
      [voids(), true, [open], /CERTEN knows of 1 that has not run, and there can be more:\n {2}(0a){32}\nLet the payments run first/],
      [voids(), false, [open], /every digest the account approved before/],
      [voids({ payments: [] }), true, [], /knows of no payment/],
      [voids({ kernel: VERIFIER_A }), true, null, /did not say which/],
      [voids({ chain_id: 1 }), true, null, /did not say which/],
      [voids({ payments: [{ tx_hash: 'run: rm' }] }), true, null, /did not say which/],
      [undefined, true, null, /is void, and so is every digest/],
    ] as const) {
      const gw = await gateway((e) => {
        if (e.path !== '/v1/governance') return { body: { status: 'submitted' } };
        const a = writeAnswer(e, { memo: KERNEL_MEMO });
        return { ...a, body: { ...a.body, signing_data: { ...a.body.signing_data, ...(said ? { control_voids: said } : {}) } } };
      });
      try {
        let lines = '';
        const done = writeKernelIntent(clientFor(gw.url), {
          intent, identity: 'acc://harbor.acme', page: 'acc://harbor.acme/book/1', signer: ed25519Signer(), review: { now: NOW, release, partition: 'BVN1' },
          beforeVoids: (v) => { expect(gw.seen.map((e) => e.path)).toEqual(['/v1/governance']); expect(v.payments).toEqual(payments); lines = v.lines.join('\n'); return yes; },
        });
        if (yes) expect((await done).voidedPayments).toEqual(payments);
        else await expect(done).rejects.toMatchObject({ code: 'SIGNING_DECLINED', message: expect.stringContaining('nothing was signed') });
        expect(lines).toMatch(words);
        expect(gw.seen.filter((e) => e.path.endsWith('/signature'))).toHaveLength(yes ? 1 : 0);
      } finally { gw.close(); }
    }
  });
  it('where CERTEN keeps the key: shows the list first, sends exactly what was shown, and shows a list that has grown again', async () => {
    const intent = await buildKernelIntent({ principalOrControlUrl: CONTROL, evm: fakeEvm().evm, now: NOW, legs: [{ chainId: SEPOLIA, kernel: K1, ops: [{ kind: 'add', addr: VERIFIER_A, codeHash: VERIFIER_A_CODE }], salt: '0x' + '01'.repeat(32) }] } as any);
    const [a, b] = ['0a'.repeat(32), '0b'.repeat(32)];
    const said = (...payments: string[]) => ({ as_of: 'x', chain_id: Number(SEPOLIA), kernel: K1.toLowerCase(), payments: payments.map((tx_hash) => ({ tx_hash })), message: 'm' });
    const unread = { listed: false, message: 'no kernel account that your organisation ordered' };
    // Each step: what the gateway says when the request names too little; it signs when the request names everything.
    const go = async (steps: object[], ask: ((payments: string[] | null) => boolean) | null) => {
      const shown: (string[] | null)[] = [];
      let n = 0;
      const gw = await gateway((e) => {
        const now = steps[Math.min(n, steps.length - 1)] as { payments?: { tx_hash: string }[] };
        n += 1;
        const seen = (e.body as any).control_voids_seen as string[] | undefined;
        if (!seen || (now.payments ?? []).some((p) => !seen.includes(p.tx_hash))) return { status: 409, body: { error: 'x', code: 'CONTROL_VOIDS_UNSEEN', control_voids: now } };
        return { status: 201, body: { governance_op_id: 'g1', status: 'submitted', signing_mode: 'provider', tx_hash: 'cd'.repeat(32) } };
      });
      try {
        const done = await writeKernelIntent(clientFor(gw.url), {
          intent, identity: 'acc://harbor.acme', page: 'acc://harbor.acme/book/1', signer: ed25519Signer(), review: { now: NOW, release, partition: 'BVN1' },
          ...(ask ? { beforeVoids: (v: { payments: string[] | null }) => { shown.push(v.payments); return ask(v.payments); } } : {}),
        }).catch((e) => e);
        return { done, shown, sent: gw.seen.map((e) => (e.body as any).control_voids_seen) };
      } finally { gw.close(); }
    };
    const yes = () => true;
    expect(await go([said(a)], yes)).toMatchObject({ done: { signedBy: 'provider', voidedPayments: [a] }, shown: [[a]], sent: [undefined, [a]] });
    expect(await go([said(a), said(a, b)], yes)).toMatchObject({ done: { voidedPayments: [a, b] }, shown: [[a], [a, b]], sent: [undefined, [a], [a, b]] });
    expect(await go([said()], yes)).toMatchObject({ done: { voidedPayments: [] }, shown: [[]], sent: [undefined, []] });
    expect(await go([unread], yes)).toMatchObject({ done: { voidedPayments: null }, shown: [null], sent: [undefined, []] });
    // A no, at the first list or at the longer one, sends nothing more.
    expect(await go([said(a)], () => false)).toMatchObject({ done: { code: 'SIGNING_DECLINED' }, sent: [undefined] });
    expect(await go([said(a), said(a, b)], (p) => p!.length === 1)).toMatchObject({ done: { code: 'SIGNING_DECLINED' }, sent: [undefined, [a]] });
    // Nobody to ask: the refusal comes as it is, with the list, and nothing is filled in.
    expect(await go([said(a)], null)).toMatchObject({ done: { code: 'CONTROL_VOIDS_UNSEEN', body: { control_voids: said(a) } }, sent: [undefined] });
    // A list about another account is not shown as this one's, and what is refused again with nothing new to show ends.
    expect(await go([{ ...said(a), kernel: VERIFIER_A }], yes)).toMatchObject({ done: { code: 'CONTROL_VOIDS_UNSEEN' }, shown: [null], sent: [undefined, []] });
  });
  it('a window that ends while the person reads is noticed after the yes', async () => {
    const end = Math.floor(Date.now() / 1000) + 1;
    const intent = await pay({ now: end - 100, notBefore: end - 160, notAfter: end });
    const gw = await gateway(() => ({ status: 500 }));
    try {
      await expect(writeKernelIntent(clientFor(gw.url), { intent, identity: 'acc://harbor.acme', page: 'acc://harbor.acme/book/1', signer: ed25519Signer(), review: { release }, beforeSign: async () => { await new Promise((r) => { setTimeout(r, 2100); }); return true; } }))
        .rejects.toMatchObject({ code: 'KERNEL_REVIEW_REFUSED' });
      expect(gw.seen).toEqual([]);
    } finally { gw.close(); }
  });
  it('a refusing review sends nothing', async () => {
    const intent = await pay();
    const gw = await gateway(() => ({ status: 500 }));
    try {
      await expect(writeKernelIntent(clientFor(gw.url), { intent, identity: 'acc://harbor.acme', page: 'acc://harbor.acme/book/1', signer: ed25519Signer(), review: { now: NOW + 86400, release } }))
        .rejects.toMatchObject({ code: 'KERNEL_REVIEW_REFUSED' });
      expect(gw.seen).toHaveLength(0);
    } finally { gw.close(); }
  });
  it('the header encoding behind the check is the one accumulate.js hashes (memo, metadata absent)', async () => {
    const intent = await pay();
    const metadata = { type: 'ed25519', public_key: '33'.repeat(32), signer: 'acc://harbor.acme/book/1', signer_version: 1, timestamp_us: 1790000000000000 };
    const r = reconstructSigning({ header: { principal: PRINCIPAL }, body: { type: 'writeData', entry: { type: 'doubleHash', data: intent.items.map((h) => h.slice(2)) } } }, metadata);
    expect(kernelTxHash(encodeKernelHeader({ principal: PRINCIPAL, initiator: '0x' + r.initiator }), intent.entryHash)).toBe('0x' + r.transactionHash);
  });
});

describe('kernelEvmReaderFromRpc', () => {
  const fakeFetch = (chainHex: string, seen: unknown[]) => (async (_url: string, init: { body: string }) => {
    const req = JSON.parse(init.body);
    seen.push([req.method, req.params]);
    const result = req.method === 'eth_chainId' ? chainHex : req.method === 'eth_getCode' ? '0x6080' : EPOCH;
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }), { status: 200 });
  }) as unknown as typeof fetch;
  it('checks the chain once, then asks eth_getCode and eth_call at latest', async () => {
    const seen: unknown[] = [];
    const r = kernelEvmReaderFromRpc({ [SEPOLIA.toString()]: 'https://node.example/k' }, { fetch: fakeFetch('0xaa36a7', seen) });
    const intent = await buildKernelIntent({ principalOrControlUrl: PRINCIPAL, evm: r, now: NOW, legs: [{ chainId: SEPOLIA, kernel: K1, calls: [{ target: RECIPIENT }] }] });
    expect(intent.legs[0]!.epoch).toBe(EPOCH);
    expect(seen).toEqual([['eth_chainId', []], ['eth_getCode', [K1, 'latest']], ['eth_call', [{ to: K1, data: KERNEL_EPOCH_SELECTOR }, 'latest']]]);
  });
  it('refuses a node on another chain, and a chain with no node', async () => {
    const r = kernelEvmReaderFromRpc({ [SEPOLIA.toString()]: 'https://node.example/k' }, { fetch: fakeFetch('0x1', []) });
    await expect(r.getCode(SEPOLIA, K1)).rejects.toMatchObject({ code: 'KERNEL_EPOCH_UNREADABLE' });
    await expect(r.getCode(BASE, K1)).rejects.toMatchObject({ code: 'KERNEL_EPOCH_UNREADABLE' });
  });
});
