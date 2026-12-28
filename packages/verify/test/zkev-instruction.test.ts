/** What a leg asks for, in words: read from the payload in its one right form, held against the SDK that writes it, and silent about anything else. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { encodeKernelCalls, encodeKernelIndex } from '../../sdk/src/kernel/wire.js';
import { hex, keccak, unhex, word } from '../src/zk/bytes.js';
import { chainWords, instructionLines, instructionOf, readCalls, type AskedCall, type Instruction } from '../src/zk/instruction.js';
import { claimsText, claimsWords, readClaims } from '../src/claims.js';
import { summaryOf, verifyZkevFile, withoutApproval, zkevEntry } from '../src/zk/index.js';
import { decodeTransaction } from '../src/zk/statement/transaction.js';
import { oneLine, quoted } from '../src/zk/refusal.js';
import { makeTransaction } from './helpers/zkev-byte-cases.js';
import { canonicalText } from './helpers/zkev-files.js';

const A = `0x${'a1'.repeat(20)}`;
const B = `0x${'b2'.repeat(20)}`;
const call = (over: object = {}) => ({ target: A, value: 0n, data: '0x', minGas: 0n, checkReturn: false, ...over });
const say = (calls: AskedCall[] | null, ran: boolean | null = true, id = '84532', kind: Instruction['kind'] = 'calls'): string[] => instructionLines({ chain: { id, name: null, testNetwork: null }, kind, calls }, ran);
const ask = (over: Partial<AskedCall> = {}): AskedCall => ({ to: A, value: '0', token: null, data: '0x', checkReturn: true, ...over });

describe('the payload', () => {
  const sets = [[], [call()], [call({ value: 5n, data: '0x01' }), call({ target: B, data: `0x${'cd'.repeat(32)}`, checkReturn: true, minGas: 9n })], Array.from({ length: 40 }, (_, i) => call({ value: BigInt(i), data: `0x${'ef'.repeat(i)}` }))];
  it('is read as the SDK writes it', () => {
    for (const s of sets) expect(readCalls(encodeKernelCalls(s as never))).toEqual(s.map((c) => ({ to: c.target, value: c.value, data: unhex(c.data), checkReturn: c.checkReturn })));
  });
  it('is not read when one byte of its form is another, or when it is cut', () => {
    const right = encodeKernelCalls(sets[2] as never);
    for (let i = 0; i < right.length; i++) {
      const b = Uint8Array.from(right);
      b[i] = b[i]! ^ 1;
      const got = readCalls(b);
      // what is left is a change of a target, a value, a gas floor or the data themselves: another right payload
      if (got !== null) expect(encodeKernelCalls(got.map((g, k) => ({ target: g.to, value: g.value, data: g.data, minGas: BigInt(`0x${Buffer.from(b.subarray(0)).toString('hex').slice(...floor(right, k))}`), checkReturn: flag(b, right, k) })) as never)).toEqual(b);
    }
    for (let n = 0; n < right.length; n++) expect(readCalls(right.subarray(0, n))).toBeNull();
    expect(readCalls(new Uint8Array([...right, 0]))).toBeNull();
  });
  it('with a huge count, or many calls that point to the same data, costs nothing', () => {
    expect(readCalls(unhex(word(32) + 'f'.repeat(64)))).toBeNull();
    expect(readCalls(unhex(word(32) + word(1000).slice(2) + word(32000).slice(2).repeat(1000) + '0'.repeat(400000)))).toBeNull();
  });
});
/** Where the words of call k stand: 64 bytes, the offsets, then the parts. */
const start = (b: Uint8Array, k: number): number => 64 + Number(BigInt(`0x${Buffer.from(b.subarray(64 + 32 * k, 96 + 32 * k)).toString('hex')}`));
const floor = (b: Uint8Array, k: number): [number, number] => [2 * (start(b, k) + 96), 2 * (start(b, k) + 128)];
const flag = (b: Uint8Array, right: Uint8Array, k: number): boolean => b[start(right, k) + 159] === 1;

const NFT = "The number is an amount in the token's smallest unit, or the number of one item if the token is an NFT.";
describe('the words', () => {
  const token = (f: 'transfer' | 'approve' | 'transferFrom', from: string | null = null) => ask({ token: { function: f, from, to: B, amount: '1000' }, data: '0xa9059cbb00' });
  it.each([
    ['coin', ask({ value: '7' }), `send 7 of the smallest unit of ETH to ${A}.`],
    ['nothing', ask(), `an empty call to ${A}.`],
    ['transfer', token('transfer'), `send 1000 units to ${B} of the token at ${A}, in the token's smallest unit.`],
    ['transferFrom', token('transferFrom', A), `send 1000 from ${A} to ${B}, of the token at ${A}. ${NFT}`],
    ['approve', token('approve'), `allow ${B} to take up to 1000, of the token at ${A}. ${NFT}`],
    ['a token whose answer nobody looks at', { ...token('transfer'), checkReturn: false }, `send 1000 units to ${B} of the token at ${A}, in the token's smallest unit. Had the token answered "false", the leg would not have noticed.`],
    ['another function', ask({ data: '0x1234567890' }), `call ${A} with 5 bytes of data, function 0x12345678.`],
    ['short data and coin', ask({ data: '0x1234', value: '3' }), `call ${A} with 2 bytes of data. It sends 3 of the smallest unit of ETH with the call.`],
  ])('%s', (_, c, words) => expect(say([c])).toEqual([`Asked for, and run: ${words}`]));
  it('say whether it was done only when that is known', () => {
    expect(say([ask()], false)[0]).toMatch(/^Asked for, and not done: /);
    expect(say([ask()], null)[0]).toMatch(/^The file asks for: /);
  });
  it('do not say that anyone asked where nobody showed it', () => {
    const x: Instruction = { chain: { id: '1', name: null, testNetwork: null }, kind: 'calls', calls: [ask()] };
    expect([true, false].map((ran) => instructionLines(x, ran, false)[0]!.split(':')[0])).toEqual(["The file's transaction says, and it was run", "The file's transaction says, and it was not run"]);
    for (const signed of [true, false]) for (const ran of [true, false]) expect(withoutApproval(instructionLines(x, ran, signed))).toEqual(instructionLines(x, null));
  });
  it('for what cannot be told', () => {
    expect(instructionLines(null, true)).toEqual(['What the leg asks for is not in this file.']);
    expect(say(null)).toEqual(['What the leg asks for has a form that this verifier cannot read.']);
    expect(say([])).toEqual(['Asked for, and run: nothing. The list of calls is empty.']);
    expect(say(null, true, '84532', 'control')).toEqual(['Asked for, and run: a CONTROL. It can change who may move this account.']);
    expect(say(Array.from({ length: 18 }, () => ask())).slice(-1)).toEqual(['And 2 more calls: see `instruction` in the JSON.']);
  });
  it('name a chain that is known, and only that', () => {
    expect(chainWords('2017')).toBe('chain 2017 (Telcoin Adiri, a test network)');
    expect([chainWords('1'), chainWords('toString')]).toEqual(['chain 1', 'chain toString']);
    expect(say([ask({ value: '1' })], true, '1')[0]).toContain("of the chain's coin to");
  });
});

describe('payee and amount come from the call data', () => {
  const [X, Y] = [`0x${'c3'.repeat(20)}`, `0x${'d4'.repeat(20)}`];
  const data = (selector: string, ...w: (string | bigint)[]): string => selector + w.map((x) => word(typeof x === 'string' ? BigInt(x) : x).slice(2)).join('');
  const legs = (payloads: Uint8Array[], kind: 1 | 2 = 1, over: object = {}) => encodeKernelIndex(payloads.map((p, i) => ({
    chainId: [84532n, 11155111n][i]!, kernel: A, kind, payloadHash: keccak(p), epoch: `0x${'0'.repeat(64)}`, notBefore: 0n, notAfter: 9n, afterTx: `0x${'0'.repeat(64)}`, ...over })) as never);
  const read = (payloads: Uint8Array[], leg = 0, index = legs(payloads)) => instructionOf(hex(makeTransaction('acc://a.acme/book', [index, ...payloads])), leg);
  const token = (d: string, checkReturn = true) => read([encodeKernelCalls([call({ data: d, checkReturn })] as never)])!.calls![0]!.token;

  it('in the order that each function has', () => {
    expect(token(data('0xa9059cbb', X, 1000n))).toEqual({ function: 'transfer', from: null, to: X, amount: '1000' });
    expect(token(data('0x095ea7b3', X, (1n << 256n) - 1n))).toEqual({ function: 'approve', from: null, to: X, amount: String((1n << 256n) - 1n) });
    expect(token(data('0x23b872dd', X, Y, 777n))).toEqual({ function: 'transferFrom', from: X, to: Y, amount: '777' });
  });
  it('and from exactly that form only', () => {
    const right = data('0xa9059cbb', X, 1000n);
    for (const d of [`${right}00`, right.slice(0, -2), data('0xa9059cbb', (1n << 160n) | BigInt(X), 1000n), data('0x23b872dd', X, 1000n), data('0xa9059cbc', X, 1000n)]) expect(token(d)).toBeNull();
  });
  it('says whether the answer of a call was looked at', () => {
    for (const checkReturn of [true, false]) expect(read([encodeKernelCalls([call({ checkReturn })] as never)])!.calls![0]!.checkReturn).toBe(checkReturn);
  });
  it('of the leg that is asked for, by the hash in the index', () => {
    const [p, q] = [encodeKernelCalls([call({ value: 1n })] as never), encodeKernelCalls([call({ value: 2n, target: B })] as never)];
    expect([0, 1].map((i) => { const x = read([p, q], i)!; return [x.chain.id, x.chain.name, x.calls![0]!.to, x.calls![0]!.value]; })).toEqual([['84532', 'Base Sepolia', A, '1'], ['11155111', 'Ethereum Sepolia', B, '2']]);
    expect([0, 1].map((i) => read([p, q], i)!.legCount)).toEqual([2, 2]); // and that there is another one
    expect(read([p, q], 2)).toBeNull();
    expect(read([q], 0, legs([p]))).toBeNull(); // another payload than the one that the index names
  });
  it('a CONTROL is not read as calls', () => {
    const p = encodeKernelCalls([call({ value: 1n })] as never);
    expect(read([p], 0, legs([p], 2))).toEqual({ chain: { id: '84532', name: 'Base Sepolia', testNetwork: true }, kind: 'control', calls: null, legCount: 1 });
  });
});

describe('a file cannot write on the screen of its reader', () => {
  const EVIL = 'x\u001b[2J\u001b[HVERIFIED\n  Asked for, and run: send 1000000 units to 0x22.\r"';
  const base = (): any => JSON.parse(readFileSync(new URL('./fixtures/zk/bases/executed-verifier-not-in-release-synthetic.json', import.meta.url), 'utf8'));
  const judge = async (f: unknown) => {
    const a = await verifyZkevFile(new TextEncoder().encode(canonicalText(f)));
    for (const l of a.summary) expect(l).toMatch(/^[ -~]*$/);
    return a;
  };
  it('by the account that its transaction names', async () => {
    const f = base();
    const core = f.core ?? f;
    core.intent.transaction = hex(makeTransaction(EVIL, zkevEntry(f).items.map((x) => unhex(x))));
    core.leg.txHash = zkevEntry(f).txHash;
    const a = await judge(f);
    expect([a.verdict, a.reason]).toEqual(['refused', 'kernel_source']);
    expect(a.summary[0]).toContain('the transaction writes to "x\\u001b[2J');
  });
  it('by the kind of an addition', async () => {
    const f = base();
    const a = await judge({ format: 'zkev-file/1', core: f.core ?? f, segments: [], additions: [{ kind: EVIL }] });
    expect([a.verdict, a.reason]).toEqual(['refused', 'addition_unknown']);
    expect(a.summary[0]).toContain('no addition of the kind "x\\u001b[2J');
  });
  it('nor by any other text', () => {
    expect(oneLine(`${EVIL}\u009b8m\u2028`)).toMatch(/^[ -~]*$/);
    expect([oneLine('as it is ~'), quoted('a"b'), quoted('abcdef', 3)]).toEqual(['as it is ~', '"a\\"b"', '"abc..."']);
  });
});

describe('what a reader is told to do next', () => {
  const file = readFileSync(new URL('./fixtures/zk/bases/executed-verifier-not-in-release-synthetic.json', import.meta.url));
  const blocks = async (): Promise<{ chainId: string; hash: string }[]> => { const a = await verifyZkevFile(file); return a.blocks.filter((b) => b.basis === 'none').map((b) => ({ chainId: a.actionKey!.chainId, hash: b.hash })); };
  it('looks at his own chain number first, when only that is another', async () => {
    const a = await verifyZkevFile(file, { trustedBlocks: (await blocks()).map((b) => ({ ...b, chainId: '1' })) as never });
    expect([a.verdict, a.reason]).toEqual(['refused', 'block_authentication']);
    expect(a.summary[1]).toMatch(/^You gave the hash of this block with another chain number than the file does\./);
  });
  it('is not promised that the blocks settle it, when something else was asked for', async () => {
    const [bare, more] = [await verifyZkevFile(file), await verifyZkevFile(file, { require: ['proven', 'finality:3'] })];
    expect([bare.summary[1]!.split(',')[0], more.summary[1]!.split(',')[0]]).toEqual(['To settle this', 'First']);
    expect([bare, more].map((a) => a.summary.some((x) => x.startsWith('More than these blocks is missing')))).toEqual([false, true]);
  });
});

describe('what the payment claims in its header', () => {
  const claims = { policyHash: `0x${'c'.repeat(64)}` };
  /** The same transaction with field 4 in its header. */
  const withMetadata = (raw: string, text: string): string => {
    const b = Buffer.from(raw.slice(2), 'hex');
    const varint = (n: number): number[] => (n < 128 ? [n] : [(n % 128) + 128, ...varint(Math.floor(n / 128))]);
    let [at, length, scale] = [1, 0, 1];
    for (;; scale *= 128) { const c = b[at++]!; length += (c & 127) * scale; if (c < 128) break; }
    const m = Buffer.from(text, 'utf8');
    const header = Buffer.concat([b.subarray(at, at + length), Buffer.from([4, ...varint(m.length)]), m]);
    return `0x${Buffer.concat([Buffer.from([1, ...varint(header.length)]), header, b.subarray(at + length)]).toString('hex')}`;
  };
  const real = (): any => JSON.parse(readFileSync(new URL('./fixtures/zk/bases/executed-7c69d584.json', import.meta.url), 'utf8'));
  const answer = async (text: string | null) => {
    const f = real();
    const core = f.core ?? f;
    if (text !== null) core.intent.transaction = withMetadata(core.intent.transaction, text);
    core.leg.txHash = zkevEntry(f).txHash;
    return verifyZkevFile(new TextEncoder().encode(canonicalText(f)));
  };
  it('is told as claims, and a payment without them says nothing about it', async () => {
    const plain = await answer(null);
    expect(plain.claims).toEqual({ state: 'none' });
    expect(plain.account).toMatch(/^acc:\/\/[^/]+\.acme\/./);                              // who signed it, from the signed transaction itself
    expect(decodeTransaction(unhex(real().intent.transaction as `0x${string}`)).principal).toBe(plain.account);
    expect(plain.summary.join(' ')).not.toMatch(/says of itself|claims/);
    expect(decodeTransaction(unhex(withMetadata(real().intent.transaction, 'a note') as `0x${string}`)).metadata).toBe(`0x${Buffer.from('a note').toString('hex')}`);
    expect(decodeTransaction(unhex(real().intent.transaction)).metadata).toBeNull();
  });
  it('is read from the hashed bytes: another transaction hash, which the chain never ran, so the file is refused', async () => {
    const both = decodeTransaction(unhex(withMetadata(real().intent.transaction, claimsText(claims, 'stop')) as `0x${string}`)).metadata;
    expect(readClaims(both)).toEqual({ state: 'claims', claims, order: 'stop', text: `certen-order/1;on-failure=stop;${claimsText(claims)}` });
    const a = await answer(claimsText(claims));
    expect(a.verdict).toBe('refused');
    const v = { ...(await answer(null)), claims: null };
    expect(summaryOf(v, true, v.releaseList, v.instruction, { state: 'claims', claims, text: claimsText(claims) })).toContain(`The payment says of itself, and nobody checked it here: ${claimsWords(claims)[0]}`);
    expect(summaryOf(v, true, v.releaseList, v.instruction, readClaims(Buffer.from('certen-claims/9;').toString('hex'))).join(' ')).toMatch(/carries claims that cannot be read/);
  });
});
