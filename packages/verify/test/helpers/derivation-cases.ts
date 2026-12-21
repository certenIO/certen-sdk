// 1,000 kernel indexes made from a fixed seed, about a third of them broken in one place. The same cases are asked of DerivationV1.sol
// (tools/zkev/derivation_sol.mjs) and of this package. No test library here.
import { createHash } from 'node:crypto';

export interface Case { index: string; others: string[]; txHash: string; accountId: string; kernel: string; chainId: string }
export const SEED = 'certen zkev derivation 1';
const WEEK = 604800n;

/** Bytes from sha256(seed, counter). */
function dice(seed: string): { bytes: (n: number) => Buffer; below: (n: number) => number } {
  let at = 0;
  let pool = Buffer.alloc(0);
  const bytes = (n: number): Buffer => {
    while (pool.length < n) pool = Buffer.concat([pool, createHash('sha256').update(`${seed} ${at++}`).digest()]);
    const out = pool.subarray(0, n);
    pool = pool.subarray(n);
    return out;
  };
  return { bytes, below: (n) => bytes(4).readUInt32BE() % n };
}
const word = (x: bigint): string => x.toString(16).padStart(64, '0');

export function derivationCases(seed = SEED, count = 1000): Case[] {
  const { bytes, below } = dice(seed);
  const h = (n: number): string => bytes(n).toString('hex');
  const pick = <T>(a: readonly T[]): T => a[below(a.length)]!;
  return Array.from({ length: count }, () => {
    const n = pick([1, 1, 2, 2, 3, 4, 5, 7, 8, 9, 15, 16]);
    const control = n === 1 && below(3) === 0;
    const legs = Array.from({ length: n }, () => {
      const notBefore = BigInt(below(2 ** 31)) + (below(20) === 0 ? 2n ** 64n - 2n ** 32n : 0n);
      return [word(pick([1n, 84532n, 11155111n, 421614n, 2017n, 2n ** 255n + 1n])), word(BigInt('0x' + h(20))), word(control ? 2n : 1n), h(32), pick([word(0n), h(32)]),
        word(notBefore), word(notBefore + pick([0n, WEEK, BigInt(below(604801))])), pick([word(0n), h(32)])];
    });
    let head = [Buffer.from('CERTEN-KERNEL-INDEX').toString('hex').padEnd(64, '0'), word(1n), word(BigInt(n))];
    let others = Array.from({ length: n }, () => h(32));
    let cut = 0;
    const asked = { ...pick(legs) };
    const leg = pick(legs);
    switch (below(40)) { // one fault, or none
      case 0: head[0] = h(32); break;
      case 1: head[1] = word(pick([0n, 2n, 2n ** 32n + 1n])); break;
      case 2: head[2] = word(pick([0n, BigInt(n) + 1n, 17n, 2n ** 64n + BigInt(n)])); break;
      case 3: cut = pick([1, 31, 32, 256]); break;
      case 4: cut = -pick([1, 32, 256]); break;
      case 5: leg[0] = word(0n); break;
      case 6: leg[1] = word(0n); break;
      case 7: leg[1] = pick(['000000000000000000000001', '800000000000000000000000']) + leg[1]!.slice(24); break;
      case 8: leg[2] = word(pick([0n, 3n, 257n, 2n ** 255n + 1n])); break;
      case 9: leg[2] = word(2n); break;
      case 10: leg[6] = word(BigInt('0x' + leg[5]) - 1n + (BigInt('0x' + leg[5]) === 0n ? 1n : 0n)); break;
      case 11: leg[6] = word(BigInt('0x' + leg[5]) + WEEK + 1n); break;
      case 12: [leg[5], leg[6]] = [word(2n ** 64n), word(2n ** 64n + 1n)]; break;
      case 13: legs.at(-1)!.splice(0, 2, legs[0]![0]!, legs[0]![1]!); break;
      case 14: others = others.slice(1); break;
      case 15: others = [...others, h(32)]; break;
      case 16: asked[0] = word(7n); break;
      case 17: asked[1] = word(BigInt('0x' + h(20))); break;
      case 18: asked[0] = asked[0] === word(1n) ? word(84532n) : word(1n); break;
      default:
    }
    let index = [...head, ...legs.flat()].join('');
    index = cut > 0 ? index.slice(0, -2 * cut) : index + h(-cut);
    return { index: '0x' + index, others: others.map((x) => '0x' + x), txHash: '0x' + h(32), accountId: '0x' + h(32), kernel: '0x' + asked[1]!.slice(24), chainId: String(BigInt('0x' + asked[0])) };
  });
}
/** The 45 shared vectors of DERIVATION_V1.md, as they stand in the SDK. */
export const sharedCases = (text: string): Case[] => JSON.parse(text).vectors.map((v: any) => ({
  index: '0x' + v.index, others: v.others.map((x: string) => '0x' + x), txHash: '0x' + v.txHash, accountId: '0x' + v.accountId, kernel: v.kernel, chainId: String(v.chainId),
}));
export const SHARED = '../sdk/test/fixtures/kernel/derivation-vectors.json';
export const casesHash = (cases: readonly Case[]): string => createHash('sha256').update(JSON.stringify(cases)).digest('hex');
