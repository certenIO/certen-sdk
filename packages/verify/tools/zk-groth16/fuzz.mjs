#!/usr/bin/env node
// Fuzzing of the decoders of src/zk/groth16 (OV standard V12), against tools/zkev/bn254.py, which shares no code with them and agrees with the contracts on
// every vector. Starts from the true proofs of the vectors, changes them, and compares each answer. Half of the changes of a proof keep it true: a Groth16
// proof can be written anew by anyone, so "taken" is tested too, not only "refused".
//   node tools/zk-groth16/fuzz.mjs <g1|g2|proofA|proofB> [--seconds 3600] [--seed 1]
// Exit 1 on the first difference, on an exception, and on an answer that takes longer than five seconds. One line at the end says how many of each answer.
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { bn254 } from '@noble/curves/bn254.js';
import { api, build, load, root } from './build.mjs';

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const what = args[0];
if (!['g1', 'g2', 'proofA', 'proofB'].includes(what)) throw new Error('g1, g2, proofA or proofB');
const until = Date.now() + 1000 * Number(opt('--seconds', '3600'));
const z = await api(build('fuzz-' + what));
const { P, R } = z;

// ---- numbers from the seed alone
let state = createHash('sha256').update(`${what} ${opt('--seed', '1')}`).digest();
const draw = () => (state = createHash('sha256').update(state).digest());
const below = (n) => draw().readUInt32BE(0) % n;
const pick = (a) => a[below(a.length)];
const scalar = () => (BigInt('0x' + draw().toString('hex')) % (R - 1n)) + 1n;

const G1 = bn254.G1.ProjectivePoint;
const G2 = bn254.G2.ProjectivePoint;
const word = (n) => Buffer.from(n.toString(16).padStart(64, '0'), 'hex');
const num = (b) => BigInt('0x' + b.toString('hex'));
const enc1 = (p) => { if (p.is0()) return Buffer.alloc(64); const a = p.toAffine(); return Buffer.concat([word(a.x), word(a.y)]); };
const enc2 = (p) => { if (p.is0()) return Buffer.alloc(128); const a = p.toAffine(); return Buffer.concat([a.x.c1, a.x.c0, a.y.c1, a.y.c0].map(word)); };
/** a point of the twist that is not in the group of order R, almost surely: any x with a root */
function stray() {
  const { Fp2 } = bn254.fields;
  for (;;) {
    const x = { c0: scalar(), c1: scalar() };
    try { return { x, y: Fp2.sqrt(Fp2.add(Fp2.mul(Fp2.sqr(x), x), bn254.G2.CURVE.b)) }; } catch { /* no root: another x */ }
  }
}
const EDGE = [0n, 1n, 2n, P - 1n, P, P + 1n, R - 1n, R, R + 1n, (1n << 253n) - 1n, 1n << 253n, (1n << 256n) - 1n, 1n << 255n];

/** some change of bytes that knows nothing of their meaning, but for where words begin */
function damage(b, head) {
  const c = Buffer.from(b);
  const words = Math.max(0, Math.floor((c.length - head) / 32)); // none in a proof that was cut inside its head
  const at = head + 32 * below(Math.max(words, 1));
  switch (below(8)) {
    case 0: case 1: if (c.length) c[below(c.length)] ^= 1 << below(8); return c;
    case 2: if (words) word(pick(EDGE)).copy(c, at); return c;
    case 3: if (words) { const v = num(c.subarray(at, at + 32)) + pick([P, R, 1n]); if (v < 1n << 256n) word(v).copy(c, at); } return c;
    case 4: if (words > 1) { const to = head + 32 * below(words); const t = Buffer.from(c.subarray(at, at + 32)); c.copy(c, at, to, to + 32); t.copy(c, to); } return c;
    case 5: if (words) draw().copy(c, at); return c;
    case 6: return c.subarray(0, below(c.length + 1));
    default: return Buffer.concat([c, draw().subarray(0, 1 + below(32))]);
  }
}

const b = (h) => Buffer.from(h.slice(2), 'hex');
const seeds = load('test/fixtures/zk/pair-vectors.json').filter((p) => p.expect.reason === null);
const [programOf, proofOf, head, check] = what === 'proofA' ? ['programA', 'proofA', 100, z.verifySp1] : ['programB', 'proofB', 4, z.verifyRisc0];
const delta = (() => {
  const k = what === 'proofA' ? z.SP1_KEY : z.RISC0_KEY;
  const q = G2.fromAffine({ x: { c0: k.delta[0], c1: k.delta[1] }, y: { c0: k.delta[2], c1: k.delta[3] } });
  return k.negated ? q.negate() : q;
})();
/** the same proof in other words: A' = uA, B' = B/u + t*delta/u... kept simple: A' = A/u, B' = uB + u*t*delta, C' = C + tA */
function anew(proof) {
  const w = (i) => num(proof.subarray(head + 32 * i, head + 32 * i + 32));
  const [A, B, C] = [G1.fromAffine({ x: w(0), y: w(1) }), G2.fromAffine({ x: { c1: w(2), c0: w(3) }, y: { c1: w(4), c0: w(5) } }), G1.fromAffine({ x: w(6), y: w(7) })];
  const [u, t] = [scalar(), scalar()];
  return Buffer.concat([proof.subarray(0, head), enc1(A.multiply(bn254.fields.Fr.inv(u))), enc2(B.add(delta.multiply(t)).multiply(u)), enc1(C.add(A.multiply(t)))]);
}

/** -> what the oracle is asked, and our answer */
function next() {
  if (what === 'g1' || what === 'g2') {
    const size = what === 'g1' ? 64 : 128;
    let x = what === 'g1' ? enc1(G1.BASE.multiply(scalar())) : below(4) === 0 ? (() => { const p = stray(); return Buffer.concat([p.x.c1, p.x.c0, p.y.c1, p.y.c0].map(word)); })() : enc2(G2.BASE.multiply(scalar()));
    for (let i = below(3); i > 0; i--) x = damage(x, 0);
    if (x.length !== size) x = Buffer.concat([x, Buffer.alloc(size)]).subarray(0, size); // a decoder is given the right length by its caller; others are cases of the tests
    const p = (what === 'g1' ? z.decodeG1 : z.decodeG2)(x);
    return [{ op: what, data: x.toString('hex') }, p === null ? 'refused' : (what === 'g1' ? enc1 : enc2)(p).toString('hex')];
  }
  const p = pick(seeds);
  let [program, values, proof] = [b(p[programOf]), b(p.publicValuesA), b(p[proofOf])];
  if (below(2)) proof = anew(proof);
  const n = below(4);
  for (let i = 0; i < n; i++) {
    const k = below(10);
    if (k === 0) { const q = damage(program, 0); if (q.length === 32) program = q; } else if (k === 1) values = damage(values, 0); else proof = damage(proof, head);
  }
  return [{ op: what, program: program.toString('hex'), values: values.toString('hex'), data: proof.toString('hex') }, ((r) => (r.holds ? 'taken' : r.reason))(check(program, values, proof))];
}

const py = spawn('python', [join(root, 'tools/zk-groth16/fuzz_oracle.py')], { stdio: ['pipe', 'pipe', 'inherit'] });
const lines = createInterface({ input: py.stdout })[Symbol.asyncIterator]();
const seen = {};
let n = 0;
while (Date.now() < until) {
  const t = Date.now();
  let asked, ours;
  try {
    [asked, ours] = next();
  } catch (e) {
    console.log(`FAIL after ${n}: an exception: ${e.stack}`);
    process.exit(1);
  }
  if (Date.now() - t > 5000) { console.log(`FAIL after ${n}: ${Date.now() - t} ms for ${JSON.stringify(asked)}`); process.exit(1); }
  py.stdin.write(JSON.stringify(asked) + '\n');
  const { value: want } = await lines.next();
  if (ours !== want) { console.log(`FAIL after ${n}: ours ${ours}, oracle ${want}, for ${JSON.stringify(asked)}`); process.exit(1); }
  const kind = /^[0-9a-f]{64,}$/.test(ours) ? 'taken' : ours;
  seen[kind] = (seen[kind] ?? 0) + 1;
  n++;
}
py.stdin.end();
console.log(`${what}: ${n} inputs, seed ${opt('--seed', '1')}, no difference. ${JSON.stringify(seen)}`);
