// The Groth16 checks of spec/ZKEV1.md 6.3 on noble's bn254, for the tests. The keys are those that tools/zkev/extract_keys.py read from
// the vendored Solidity. The shipped verifier is not this file.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { bn254 } from '@noble/curves/bn254.js';

const keys = JSON.parse(readFileSync(new URL('../../tools/zkev/keys.json', import.meta.url), 'utf8'));
const { Fp, Fp2, Fp12, Fr } = bn254.fields;
const sha = (...b: Uint8Array[]): Buffer => b.reduce((h, x) => h.update(x), createHash('sha256')).digest();
const big = (b: Uint8Array): bigint => BigInt('0x' + (Buffer.from(b).toString('hex') || '0'));
const G1 = bn254.G1.ProjectivePoint;
const G2 = bn254.G2.ProjectivePoint;

const inField = (x: bigint): bigint => {
  if (x >= Fp.ORDER) throw new Error('coordinate above the field');
  return x;
};
const g1 = (x: bigint, y: bigint) => {
  if (x === 0n && y === 0n) return G1.ZERO;
  const p = G1.fromAffine({ x: inField(x), y: inField(y) });
  p.assertValidity();
  return p;
};
const g2 = (x0: bigint, x1: bigint, y0: bigint, y1: bigint) => {
  if (x0 === 0n && x1 === 0n && y0 === 0n && y1 === 0n) return G2.ZERO;
  const p = G2.fromAffine({ x: Fp2.fromBigTuple([inField(x0), inField(x1)]), y: Fp2.fromBigTuple([inField(y0), inField(y1)]) });
  p.assertValidity();
  return p;
};
const k1 = (k: string[]) => g1(BigInt(k[0]!), BigInt(k[1]!));
const k2 = (k: string[]) => g2(BigInt(k[0]!), BigInt(k[1]!), BigInt(k[2]!), BigInt(k[3]!));

function groth16(key: 'sp1' | 'risc0', inputs: bigint[], proof: Uint8Array): boolean {
  if (inputs.some((x) => x >= Fr.ORDER)) return false;
  const w = Array.from({ length: 8 }, (_, i) => big(proof.subarray(32 * i, 32 * i + 32)));
  const k = keys[key];
  try {
    // the contracts' order of a G2 point: imaginary part first
    const [a, b, c] = [g1(w[0]!, w[1]!), g2(w[3]!, w[2]!, w[5]!, w[4]!), g1(w[6]!, w[7]!)];
    let acc = k1(k.ic[0]);
    inputs.forEach((x, i) => { if (x !== 0n) acc = acc.add(k1(k.ic[i + 1]).multiply(x)); });
    const pairs = [[a.negate(), b], [k1(k.alpha), k2(k.beta)], [acc, k2(k.gamma)], [c, k2(k.delta)]] as const;
    const live = pairs.filter(([p, q]) => !p.equals(G1.ZERO) && !q.equals(G2.ZERO));
    return Fp12.eql(bn254.pairingBatch(live.map(([p, q]) => ({ g1: p, g2: q }))), Fp12.ONE);
  } catch {
    return false;
  }
}

export function checkA(program: Uint8Array, values: Uint8Array, proof: Uint8Array): string | null {
  if (proof.length !== 356) return proof.length > 356 ? 'trailing_bytes' : 'proof_length';
  if (!Buffer.from(proof.subarray(0, 4)).equals(Buffer.from(keys.sp1.verifierHash, 'hex').subarray(0, 4))) return 'selector';
  const [exit, root, nonce] = [0, 1, 2].map((i) => big(proof.subarray(4 + 32 * i, 36 + 32 * i)));
  if (exit !== 0n) return 'exit_code';
  if (root !== BigInt('0x' + keys.sp1.vkRoot)) return 'vk_root';
  return groth16('sp1', [big(program), big(sha(values)) & ((1n << 253n) - 1n), 0n, root!, nonce!], proof.subarray(100)) ? null : 'groth16_a';
}

export function checkB(image: Uint8Array, journal: Uint8Array, seal: Uint8Array): string | null {
  if (seal.length !== 260) return seal.length > 260 ? 'trailing_bytes' : 'proof_length';
  if (Buffer.from(seal.subarray(0, 4)).toString('hex') !== 'e71e6620') return 'selector';
  const split = (d: Uint8Array): bigint[] => [big(Buffer.from(d.subarray(0, 16)).reverse()), big(Buffer.from(d.subarray(16)).reverse())];
  const output = sha(sha(Buffer.from('risc0.Output')), sha(journal), Buffer.alloc(32), Buffer.from([2, 0]));
  const claim = sha(sha(Buffer.from('risc0.ReceiptClaim')), Buffer.alloc(32), image, Buffer.from(keys.risc0.postState, 'hex'), output,
    Buffer.alloc(8), Buffer.from([4, 0]));
  const inputs = [...split(Buffer.from(keys.risc0.controlRoot, 'hex')), ...split(claim), BigInt('0x' + keys.risc0.bn254ControlId)];
  return groth16('risc0', inputs, seal.subarray(4)) ? null : 'groth16_b';
}
