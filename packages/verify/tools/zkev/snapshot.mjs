// Reads from the target chains, with two independent providers per chain, what the deployment records do not hold:
// runtime code hashes, the instructions in them that could change or replace a record (C07 1.4), the light client's first stored header and constants, the adapter's lowest height.
// usage: node snapshot.mjs [--providers <file {chain id: [url, url]}>] <folder with testnet-*.json records> <record.json>...
// Writes code-hashes.json and checkpoints.json into that folder, and their day and sha256 into SOURCES.json. It writes them whole: name every record. Addresses come from the records only.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { keccak_256 } from '@noble/hashes/sha3';

const args = process.argv.slice(2);
const PROVIDERS = args[0] === '--providers' ? JSON.parse(fs.readFileSync(args.splice(0, 2)[1], 'utf8')) : {
  84532: ['https://base-sepolia.gateway.tenderly.co', 'https://base-sepolia-rpc.publicnode.com'],
  11155111: ['https://sepolia.gateway.tenderly.co', 'https://ethereum-sepolia-rpc.publicnode.com'],
  421614: ['https://arbitrum-sepolia.gateway.tenderly.co', 'https://arbitrum-sepolia-rpc.publicnode.com'],
  2017: ['https://node1.telcoin.network', 'https://rpc.adiri.tel'],
};
const hex = (b) => '0x' + Buffer.from(b).toString('hex');
const keccak = (b) => hex(keccak_256(b));
const selector = (s) => keccak(Buffer.from(s)).slice(0, 10);

async function rpc(url, method, params) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(20000),
      });
      const j = await r.json();
      if (j.error) throw new Error(JSON.stringify(j.error));
      return j.result;
    } catch (e) {
      if (i === 5) throw new Error(`${url} ${method}: ${e.message}`);
      await new Promise((s) => setTimeout(s, 1500 * (i + 1)));
    }
  }
}
async function agreed(chain, method, params) {
  const v = [];
  for (const u of PROVIDERS[chain]) v.push(JSON.stringify(await rpc(u, method, params)));
  if (new Set(v).size !== 1) throw new Error(`providers of ${chain} differ for ${method} ${JSON.stringify(params)}`);
  return JSON.parse(v[0]);
}

// The compiler's metadata can stand at the end: a CBOR map, then its length in two bytes. It is never run. Code without one is read to its end.
const OTHERS = { 0xf0: 'CREATE', 0xf2: 'CALLCODE', 0xf4: 'DELEGATECALL', 0xf5: 'CREATE2', 0xff: 'SELFDESTRUCT' };
function risky(code) {
  if (code[0] === 0xef) return ['DELEGATION']; // EIP-7702
  const map = code.length - 2 - (code.at(-2) * 256 + code.at(-1));
  const end = map > 0 && code[map] >> 4 === 0xa && code[map + 1] >> 4 === 6 ? map : code.length;
  const found = new Set();
  for (let i = 0; i < end; i += code[i] >= 0x60 && code[i] <= 0x7f ? code[i] - 0x5e : 1) if (OTHERS[code[i]]) found.add(OTHERS[code[i]]);
  return [...found].sort();
}

const [folder, ...records] = args;
const day = new Date().toISOString().slice(0, 10); // the day on which the reading begins
const codes = { chains: {} };
const marks = { chains: {} };
for (const f of records) {
  const r = JSON.parse(fs.readFileSync(path.join(folder, f), 'utf8'));
  const a = Object.fromEntries(Object.entries(r.addresses).map(([k, v]) => [k, v.toLowerCase()]));
  for (const chain of Object.keys(r.chains)) {
    codes.chains[chain] ??= {};
    marks.chains[chain] ??= {};
    for (const address of Object.values(a)) {
      const code = await agreed(chain, 'eth_getCode', [address, 'latest']);
      if (code === '0x') throw new Error(`no code at ${address} on ${chain}`);
      const bytes = Buffer.from(code.slice(2), 'hex');
      codes.chains[chain][address] = { codeHash: keccak(bytes), risky: risky(bytes), providers: PROVIDERS[chain].map((u) => new URL(u).host) };
    }
    const call = (to, sig, arg = '') => agreed(chain, 'eth_call', [{ to, data: selector(sig) + arg }, 'latest']);
    const lc = a.AccumulateLightClient;
    const height = BigInt(await call(lc, 'CHECKPOINT_HEIGHT()'));
    const rec = await call(lc, 'acceptedRecord(uint64)', height.toString(16).padStart(64, '0'));
    const w = rec.slice(2).match(/.{64}/g);
    const program = async (n) => { const v = await call(lc, n); return BigInt(v) === 0n ? null : v; };
    marks.chains[chain][lc] = {
      aggProgramA: await program('AGG_PROGRAM_A()'),
      aggProgramB: await program('AGG_PROGRAM_B()'),
      chainIdHash: await call(lc, 'CHAIN_ID_HASH()'),
      headerHash: '0x' + w[0],
      height: height.toString(),
      nextValsHash: '0x' + w[1],
      stepProgramA: await call(lc, 'STEP_PROGRAM_A()'),
      stepProgramB: await call(lc, 'STEP_PROGRAM_B()'),
      timeNanos: BigInt('0x' + w[3]).toString(),
      timeSeconds: BigInt('0x' + w[2]).toString(),
    };
    if (r.checkpoint?.height !== undefined && BigInt(r.checkpoint.height) !== height) throw new Error('checkpoint differs from the record');
    const back = (x) => '0x' + x.slice(26);
    const five = r.statementVersion === 5;
    const an = five ? a.CertenAnchorZKV5 : a.CertenAnchorZK;
    const adapters = five ? [a.KernelAdapterV9, a.KernelAdapterV9Control] : [a.KernelAdapter];
    // A record of version 5 does not name the verifiers of the two proof systems: its anchor has those of the light client.
    const lcA = back(await call(lc, 'VERIFIER_A()'));
    const lcB = back(await call(lc, 'VERIFIER_B()'));
    const word = (n) => BigInt(n).toString(16).padStart(64, '0');
    const checks = [
      [back(await call(an, 'LIGHT_CLIENT()')), lc, 'anchor -> light client'],
      [lcA, a.SP1Verifier ?? lcA, 'light client -> SP1'],
      [lcB, a.RiscZeroGroth16Verifier ?? lcB, 'light client -> RISC Zero'],
      [back(await call(an, 'VERIFIER_A()')), lcA, 'anchor -> SP1'],
      [back(await call(an, 'VERIFIER_B()')), lcB, 'anchor -> RISC Zero'],
      [await call(an, 'INTENT_PROGRAM_A()'), r.programIds.intentA, 'intent program A'],
      [await call(an, 'INTENT_PROGRAM_B()'), r.programIds.intentB, 'intent program B'],
    ];
    for (const ad of adapters) checks.push([back(await call(ad, 'ANCHOR()')), an, 'adapter -> anchor']);
    if (five) {
      checks.push([BigInt(await call(an, 'GUEST_VERSION()')), 5n, 'the statement version of the anchor']);
      checks.push([await call(an, 'CHAIN_ID_HASH()'), '0x' + createHash('sha256').update(r.partition).digest('hex'), 'the partition of the anchor']);
      checks.push([BigInt(await call(an, 'LOWEST_RULES()')), BigInt(Math.min(...r.rules)), 'the lowest rules']);
      for (const n of r.rules) checks.push([BigInt(await call(an, 'listed(uint32)', word(n))), 1n, `the anchor lists ${n}`]);
      checks.push([BigInt(await call(an, 'listed(uint32)', word(Math.max(...r.rules) + 1))), 0n, 'the anchor lists nothing later']);
    } else {
      checks.push([BigInt(await call(an, 'REQUIRED_FLAGS()')), BigInt(r.requiredFlags), 'required flags']);
      checks.push([BigInt(await call(an, 'ALLOWED_EXECUTOR_VERSIONS()')), r.allowedExecutorVersions.reduce((m, v) => m | (1n << BigInt(v)), 0n), 'executors']);
    }
    for (const ad of adapters) {
      const lowest = BigInt(await call(ad, 'MIN_HEADER_HEIGHT()')).toString();
      if (five) checks.push([lowest, r.minHeaderHeight, 'the lowest height']);
      marks.chains[chain][ad] = { minHeaderHeight: lowest };
    }
    for (const [got, want, what] of checks) if (got !== want) throw new Error(`${what} on ${chain}: ${got}, the record says ${want}`);
    console.log(f, chain, 'checkpoint', height.toString());
  }
}
const sort = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])])) : v);
const sources = path.join(folder, 'SOURCES.json');
const from = fs.existsSync(sources) ? JSON.parse(fs.readFileSync(sources, 'utf8')) : {};
for (const [n, v] of [['code-hashes.json', codes], ['checkpoints.json', marks]]) {
  const text = JSON.stringify(sort(v), null, 1) + '\n';
  fs.writeFileSync(path.join(folder, n), text);
  from[n] = { date: day, sha256: '0x' + createHash('sha256').update(text).digest('hex'), tool: 'tools/zkev/snapshot.mjs' };
}
fs.writeFileSync(sources, JSON.stringify(Object.fromEntries(Object.keys(from).sort().map((k) => [k, from[k]])), null, 1) + '\n');
