/**
 * Kernel intents, version 1: the bytes. Every expected value here comes from outside this SDK:
 * - fixtures/kernel/derivation-vectors.json: the 45 shared vectors of DERIVATION_V1.md section 10, copied unchanged (derive_ref.py,
 *   DerivationV1.sol and the Go validator-kit agree on all of them);
 * - fixtures/kernel/abi-payloads.json: Solidity abi.encode of the two payload shapes, produced by Foundry `cast abi-encode`;
 * - the Accumulate entry-hash and transaction-hash values derive_ref.py's self-check pins (Accumulate's own code and a real Kermit tx);
 * - @certen.io/proof-verify's transaction rebuild (accumulate.js) for the header encoding.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { reconstructSigning } from '@certen.io/proof-verify';
import vectorsFile from './fixtures/kernel/derivation-vectors.json' with { type: 'json' };
import abiFile from './fixtures/kernel/abi-payloads.json' with { type: 'json' };
import {
  KERNEL_LEAF_TAG, KERNEL_MEMO, decodeKernelCalls, decodeKernelControl, deriveKernelLeaf, encodeKernelCalls, encodeKernelControl,
  encodeKernelHeader, encodeKernelIndex, kernelAccountId, kernelEntryHash, kernelKeccak, kernelTxHash, kernelUrlProblem, parseKernelIndex,
  readKernelIndex, checkKernelUrl, type KernelCall, type KernelIndexLeg, type KernelOp,
} from '../src/index.js';

const hex = (b: Uint8Array) => '0x' + Buffer.from(b).toString('hex');
const bytes = (h: string) => new Uint8Array(Buffer.from(h.replace(/^0x/, ''), 'hex'));
const vectors = vectorsFile.vectors;
// notAfter reaches 2^64 - 1, past a JSON number's exact range: read it from the file's text, not the parsed number.
const NOT_AFTER = [...readFileSync(new URL('./fixtures/kernel/derivation-vectors.json', import.meta.url), 'utf8').matchAll(/"notAfter": (\d+)/g)].map((m) => BigInt(m[1]!));

describe('the fixture is the shared file', () => {
  it('holds all 45 vectors (17 accepted, 28 refused)', () => {
    expect(vectors).toHaveLength(45);
    expect(vectors.filter((v) => v.ok)).toHaveLength(17);
    expect(vectorsFile.sourceSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(NOT_AFTER).toHaveLength(45);
  });
});

describe('DERIVATION_V1 shared vectors, byte for byte', () => {
  for (const [i, v] of vectors.entries()) {
    it(v.name, () => {
      const r = deriveKernelLeaf({ index: '0x' + v.index, itemHashes: v.others.map((o) => '0x' + o), txHash: '0x' + v.txHash, accountId: '0x' + v.accountId, kernel: v.kernel, chainId: v.chainId });
      expect(r.ok).toBe(v.ok);
      if (r.ok) {
        expect(r.leaf).toBe('0x' + v.leaf);
        expect(r.entryHash).toBe('0x' + v.entryHash);
        expect(r.notAfter).toBe(NOT_AFTER[i]);
        // an accepted index re-encodes to exactly its bytes
        expect(hex(encodeKernelIndex(parseKernelIndex('0x' + v.index)))).toBe('0x' + v.index);
      }
    });
  }
});

/** Which index rule each refused vector breaks (vectors that refuse for another reason parse cleanly). */
const RULE_OF: Record<string, string | null> = {
  'refuse-wrong-chain': null, 'refuse-wrong-kernel': null, 'refuse-too-few-item-hashes': null, 'refuse-too-many-item-hashes': null, 'refuse-no-item-hashes': null,
  'refuse-bad-magic': 'magic', 'refuse-version-2': 'version', 'refuse-version-0': 'version', 'refuse-count-zero': 'count',
  'refuse-count-says-2-one-record': 'length', 'refuse-trailing-byte': 'length', 'refuse-short-by-one': 'length', 'refuse-17-legs': 'count',
  'refuse-duplicate-pair': 'duplicate_pair', 'refuse-duplicate-pair-elsewhere': 'duplicate_pair', 'refuse-kind-0': 'kind', 'refuse-kind-3': 'kind',
  'refuse-kind-high-bits': 'kind', 'refuse-kernel-high-bits': 'kernel_high_bits', 'refuse-kernel-zero': 'kernel_zero', 'refuse-chain-zero': 'chain_id_zero',
  'refuse-window-over-7-days': 'window_too_long', 'refuse-notBefore-after-notAfter': 'window_order', 'refuse-notAfter-over-uint64': 'not_after_u64',
  'refuse-control-with-second-leg': 'control_not_alone', 'refuse-two-controls': 'control_not_alone', 'refuse-empty-index': 'length', 'refuse-header-only': 'length',
};

describe('ParseIndex: every rule refuses by name', () => {
  for (const v of vectors.filter((x) => !x.ok)) {
    it(`${v.name} -> ${RULE_OF[v.name] ?? 'well-formed index'}`, () => {
      expect(v.name in RULE_OF).toBe(true);
      const r = readKernelIndex('0x' + v.index);
      const want = RULE_OF[v.name];
      if (want === null) {
        expect(r.ok).toBe(true);
      } else {
        expect(r).toMatchObject({ ok: false, rule: want });
        expect(() => parseKernelIndex('0x' + v.index)).toThrow(expect.objectContaining({ code: 'KERNEL_INDEX_INVALID', details: { rule: want } }) as never);
      }
    });
  }
  it('every rule is covered by at least one vector', () => {
    const covered = new Set(Object.values(RULE_OF).filter(Boolean));
    expect([...covered].sort()).toEqual(['chain_id_zero', 'control_not_alone', 'count', 'duplicate_pair', 'kernel_high_bits', 'kernel_zero', 'kind', 'length', 'magic', 'not_after_u64', 'version', 'window_order', 'window_too_long']);
  });
});

describe('EncodeIndex refuses what ParseIndex refuses', () => {
  const good = parseKernelIndex('0x' + vectors[0]!.index)[0]!;
  const cases: [string, KernelIndexLeg[], string][] = [
    ['no legs', [], 'length'],
    ['17 legs', Array.from({ length: 17 }, (_, i) => ({ ...good, chainId: BigInt(i + 1) })), 'count'],
    ['chain zero', [{ ...good, chainId: 0n }], 'chain_id_zero'],
    ['kernel zero', [{ ...good, kernel: '0x' + '00'.repeat(20) }], 'kernel_zero'],
    ['kind 3', [{ ...good, kind: 3 as never }], 'kind'],
    ['window inverted', [{ ...good, notBefore: good.notAfter + 1n }], 'window_order'],
    ['window over 7 days', [{ ...good, notAfter: good.notBefore + 604801n }], 'window_too_long'],
    ['notAfter over uint64', [{ ...good, notBefore: 1n << 64n, notAfter: 1n << 64n }], 'not_after_u64'],
    ['duplicate pair', [good, { ...good }], 'duplicate_pair'],
    ['control in company', [{ ...good, kind: 2 }, { ...good, chainId: 5n }], 'control_not_alone'],
  ];
  for (const [name, legs, rule] of cases) {
    it(name, () => {
      expect(() => encodeKernelIndex(legs)).toThrow(expect.objectContaining({ code: 'KERNEL_INDEX_INVALID', details: { rule } }) as never);
    });
  }
  it('is 96 + 256 n bytes', () => {
    expect(encodeKernelIndex([good]).length).toBe(352);
    expect(encodeKernelIndex([good, { ...good, chainId: 7n }, { ...good, chainId: 8n }]).length).toBe(96 + 3 * 256);
  });
});

const CALLS: Record<string, KernelCall[]> = {
  'execute-one-call-defaults': [{ target: '0x1111111111111111111111111111111111111111', value: 0n, data: '0x', minGas: 50000n, checkReturn: true }],
  'execute-two-calls': [
    { target: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', value: 1000000000000000000n, data: '0xa9059cbb000000000000000000000000bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb00000000000000000000000000000000000000000000000000000000000003e8', minGas: 50000n, checkReturn: true },
    { target: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', value: 0n, data: '0x01', minGas: 0n, checkReturn: false },
  ],
  'execute-33-byte-data': [{ target: '0x1111111111111111111111111111111111111111', value: 0n, data: '0x' + 'ab'.repeat(33), minGas: 0n, checkReturn: false }],
};
const CONTROLS: Record<string, { ops: KernelOp[]; salt: string }> = {
  'control-two-ops': { ops: [{ kind: 1, addr: '0x' + '33'.repeat(20), codeHash: '0x' + '44'.repeat(32) }, { kind: 2, addr: '0x' + '55'.repeat(20), codeHash: '0x' + '00'.repeat(32) }], salt: '0x' + '66'.repeat(32) },
  'control-no-ops': { ops: [], salt: '0x' + '77'.repeat(32) },
  'control-set-helper': { ops: [{ kind: 3, addr: '0x' + '88'.repeat(20), codeHash: '0x' + '99'.repeat(32) }], salt: '0x' + '00'.repeat(31) + '01' },
};

describe('payloads equal Solidity abi.encode (Foundry cast)', () => {
  it('covers every fixture case', () => {
    expect(abiFile.cases.map((c) => c.name).sort()).toEqual([...Object.keys(CALLS), ...Object.keys(CONTROLS)].sort());
  });
  for (const c of abiFile.cases) {
    it(c.name, () => {
      const enc = c.name in CALLS ? encodeKernelCalls(CALLS[c.name]!) : encodeKernelControl(CONTROLS[c.name]!.ops, CONTROLS[c.name]!.salt);
      expect(hex(enc)).toBe(c.encoded);
      expect(kernelKeccak(enc)).toBe(c.keccak256);
      if (c.name in CALLS) expect(decodeKernelCalls(c.encoded)).toEqual(CALLS[c.name]);
      else expect(decodeKernelControl(c.encoded)).toEqual(CONTROLS[c.name]);
    });
  }
  it('a decoder refuses any non-canonical spelling', () => {
    const two = abiFile.cases.find((c) => c.name === 'execute-two-calls')!.encoded;
    const flip = (h: string, at: number, byte: string) => h.slice(0, 2 + at * 2) + byte + h.slice(4 + at * 2);
    // bool word of call 0 set to 2: checkReturn sits at tuple start + 128; tuple 0 starts at 0x20 + 0x20 + 0x40 = 0x80
    expect(() => decodeKernelCalls(flip(two, 0x80 + 128 + 31, '02'))).toThrow(expect.objectContaining({ code: 'KERNEL_PAYLOAD_INVALID' }) as never);
    // a dirty high byte in an address word
    expect(() => decodeKernelCalls(flip(two, 0x80, '01'))).toThrow(expect.objectContaining({ code: 'KERNEL_PAYLOAD_INVALID' }) as never);
    expect(() => decodeKernelCalls(two + '00')).toThrow(expect.objectContaining({ code: 'KERNEL_PAYLOAD_INVALID' }) as never);
    expect(() => decodeKernelCalls(two.slice(0, -2))).toThrow(expect.objectContaining({ code: 'KERNEL_PAYLOAD_INVALID' }) as never);
    const ctl = abiFile.cases.find((c) => c.name === 'control-two-ops')!.encoded;
    expect(() => decodeKernelControl(flip(ctl, 0x60 + 30, '01'))).toThrow(expect.objectContaining({ code: 'KERNEL_PAYLOAD_INVALID' }) as never);
    expect(() => decodeKernelControl(ctl.slice(0, -64))).toThrow(expect.objectContaining({ code: 'KERNEL_PAYLOAD_INVALID' }) as never);
  });
});

describe('Accumulate hashing (values pinned by derive_ref.py self_check)', () => {
  const items = Array.from({ length: 8 }, (_, i) => Uint8Array.of(0xa0 + i));
  const want = [
    '66687aadf862bd776c8fc18b8e9f8e20089714856ee233b3902a591d0d5f2925', 'a936dca5e1a3253a18dda01283d0870f60cffebf4a592ecacec9b0d700e9498a',
    'ae4e317fec6fbb6265305e1b21ddd0fb7eb256e080518be76b58dc14546f92e6', 'e4589d9e4917a5496d6473e8e03312a48e4505bc2079774fd8e3ac8173dcd861',
    'bb5cbec6823b0223b83926dcb9d0abf5d0b14452ccb3f497743bed2daf26fa9d', '5c47fb36935bcead8b0fcacd4e61554d133431ce1346a151cdd62ea61fb4efae',
    '8105f8bb0f098f2c61ca9ec0bfa2eae0bf428f1b4fe19bbab20e64ba3ccf3c71', 'c88617fd1d694273684ce5ee4e48002e91311f3292d302beb4f1b0d16b3d4c7c',
  ];
  it('the DoubleHash entry hash for 0 to 7 items equals Accumulate\'s own', () => {
    for (let k = 0; k < 8; k++) expect(kernelEntryHash(items.slice(0, k)), `${k} items`).toBe('0x' + want[k]);
  });
  it('the transaction hash of the synthetic Go-built transaction (FACTS.md S-tx)', () => {
    const header = encodeKernelHeader({ principal: 'acc://alice.acme/intents', initiator: '0x59eb3cb130074f7b1ddb99c8fe14f27e1dbca735bb3da82e1ff0305340a32419' });
    expect(hex(header)).toBe('0x01186163633a2f2f616c6963652e61636d652f696e74656e7473' + '0259eb3cb130074f7b1ddb99c8fe14f27e1dbca735bb3da82e1ff0305340a32419');
    expect(kernelTxHash(header, kernelEntryHash(items.slice(0, 3)))).toBe('0x67500777869fb15916cb6391e189f79ae02c3dca263f0fb8cb180898fc34d5d2');
  });
  it('the transaction hash of the real Kermit transaction R1 (header with a memo)', () => {
    const header = encodeKernelHeader({ principal: 'acc://certen-protocol.acme/billing-receipts', initiator: '0x0e2289999f38991abb5de02a64c99d45ea360f5704b5af617bdce7bc405215ab', memo: 'certen.billing.receipt_log_head size=87167' });
    expect(hex(header)).toBe('0x012b6163633a2f2f63657274656e2d70726f746f636f6c2e61636d652f62696c6c696e672d7265636569707473020e2289999f38991abb5de02a64c99d45ea360f5704b5af617bdce7bc405215ab032a63657274656e2e62696c6c696e672e726563656970745f6c6f675f686561642073697a653d3837313637');
    const entry = '0x' + createHash('sha256').update(bytes('04879f8863e6a4b934e1c86822854fe0fd1e343203ae2592031f84760b95ce22')).digest('hex');
    expect(entry).toBe('0x9400af730cfd29c38c53b2327817ef881f5bf3fac4d2dc79ee99116bb480ba06');
    expect(kernelTxHash(header, entry)).toBe('0x035e48310f63f4a7c5532e066693bc63202f73930019f1dfb34344379f60732f');
  });
  it('agrees with accumulate.js (proof-verify\'s rebuild) on a kernel header with memo, both WriteToState settings', () => {
    const items = ['0x' + vectors[0]!.index, '0x' + 'ab'.repeat(40)];
    for (const writeToState of [false, true]) {
      const metadata = { type: 'ed25519', public_key: '22'.repeat(32), signer: 'acc://alice.acme/book/1', signer_version: 1, timestamp_us: 1790000000000000 };
      const tx = { header: { principal: 'acc://alice.acme/intents', memo: KERNEL_MEMO }, body: { type: 'writeData', entry: { type: 'doubleHash', data: items.map((h) => h.slice(2)) }, ...(writeToState ? { writeToState: true } : {}) } };
      const r = reconstructSigning(tx, metadata);
      const header = encodeKernelHeader({ principal: 'acc://alice.acme/intents', initiator: '0x' + r.initiator, memo: KERNEL_MEMO });
      expect(kernelTxHash(header, kernelEntryHash(items), writeToState)).toBe('0x' + r.transactionHash);
    }
  });
  it('account id and leaf tag', () => {
    expect(kernelAccountId('acc://certen-protocol.acme/billing-receipts')).toBe('0x47c381971fd0d4a8742287fe3e62e31394b294b949a4a0ac64f7ab16ef334651');
    expect(kernelAccountId('acc://alice.acme/intents')).toBe('0x' + vectors[0]!.accountId);
    expect(KERNEL_LEAF_TAG).toBe(kernelKeccak(new TextEncoder().encode('certen:kernel:v1')));
  });
});

describe('the URL grammar of K-1.1 (CertenKernel._checkUrl)', () => {
  const ok = ['acc://alice.acme/intents', 'acc://a.b/c', 'acc://alice.acme/a/b-c_d.e~f$g&h+i=j:k@l', 'acc://x-y.acme/..a', 'acc://a/' + 'x'.repeat(247)];
  const bad: [string, string][] = [
    ['acc://a/', 'shorter than 9 bytes'], ['acc://a/' + 'x'.repeat(248), 'longer than 255 bytes'], ['ACC://alice.acme/intents', 'scheme case'],
    ['acc://Alice.acme/intents', 'upper case host'], ['acc://alice.acme/Intents', 'upper case path'], ['acc://alice.acme', 'no path'],
    ['acc://alice.acme/', 'trailing slash, empty segment'], ['acc://alice.acme/intents/', 'trailing slash'], ['acc://alice.acme//intents', 'empty segment'],
    ['acc://alice.acme/./x', 'dot segment'], ['acc://alice.acme/x/..', 'dot-dot segment'], ['acc://alice..acme/intents', 'empty host label'],
    ['acc://.alice.acme/intents', 'leading dot'], ['acc://alice.acme:80/intents', 'port'], ['acc://alice.acme:x@evil.acme/intents', 'user info'],
    ['acc://alice.acme/intents?x=1', 'query'], ['acc://alice.acme/intents#f', 'fragment'], ['acc://alice.acme/in%20tents', 'percent escape'],
    ['acc://alice_x.acme/intents', 'underscore in host'], ['acc://alice.acme/inténts', 'non-ASCII'], ['acc:/alice.acme/intents', 'not acc://'],
  ];
  for (const u of ok) it(`accepts ${u.slice(0, 40)}`, () => expect(kernelUrlProblem(u)).toBeNull());
  for (const [u, why] of bad) {
    it(`refuses: ${why}`, () => {
      expect(kernelUrlProblem(u)).not.toBeNull();
      expect(() => checkKernelUrl(u)).toThrow(expect.objectContaining({ code: 'KERNEL_URL_INVALID' }) as never);
    });
  }
});
