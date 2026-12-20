#!/usr/bin/env node
// How long one check takes (OV standard V8), one thread, from a cold start and then the middle of 50 runs.   node tools/zk-groth16/timing.mjs
import { performance } from 'node:perf_hooks';
import { api, build, load } from './build.mjs';

const b = (h) => Uint8Array.from(Buffer.from(h.slice(2), 'hex'));
const p = load('test/fixtures/zk/pair-vectors.json')[0];
const [A, B, V, PA, PB] = [p.programA, p.programB, p.publicValuesA, p.proofA, p.proofB].map(b);
const z = await api(build('timing'));
const time = (f) => { const t = performance.now(); if (f().holds !== true) throw new Error('the proof does not hold'); return performance.now() - t; };
const ms = (x) => `${x.toFixed(1)} ms`;
const both = () => z.verifyBothStacks({ program: A, publicValues: V, proof: PA }, { program: B, publicValues: V, proof: PB }, [[A, B]]);
console.log(`both stacks, first time: ${ms(time(both))}`);
for (const [name, f] of [['stack A', () => z.verifySp1(A, V, PA)], ['stack B', () => z.verifyRisc0(B, V, PB)], ['both stacks (one step, or one intent)', both]]) {
  const all = Array.from({ length: 50 }, () => time(f)).sort((x, y) => x - y);
  console.log(`${name}: middle ${ms(all[25])}, slowest ${ms(all[49])}`);
}
