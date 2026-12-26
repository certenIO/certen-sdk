#!/usr/bin/env node
// Adds the live dispute-game implementation of Base Sepolia to the finality pins, when its code is that of a pinned build.
//
//   node tools/finality-pins/extend-base-game.mjs --published <addresses.json of Base's own record of the rotation> --source <text> [--impl 0x..] [--rpc URL,URL] [--dry-run]
//   node tools/finality-pins/extend-base-game.mjs --check       offline: the rows that this tool wrote are what base-games.json records
//
// Base rotates the implementation of game type 621 whenever its prover changes: the program hashes are constructor arguments and so stand in the code, and the
// code hash is another. This tool adds a row only when (1) at least two nodes give the same live implementation and the same code, (2) that code differs from the
// code of a pinned row, which is read too and must have the pinned hash, in nothing but the three program hashes, and (3) Base's published constructor
// arguments are these. Anything else is a new release: its source must be built and read first (runbooks/2026-10-proof-v2-completion/research/R11-base-030.md).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { keccak_256 } from '@noble/hashes/sha3';

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, '..', '..', 'src', 'proof-v2', 'finality');
const FACTORY = '0xd6e6dbf4f7ea0ac412fd8b65ed297e64bb7a06e1';
const TYPE = 621;
export const WORDS = ['tee_image_hash', 'zk_range_hash', 'zk_aggregate_hash'];
const FIRST_WORD = 5; // of the constructor's 18 words, the three hashes are 5, 6 and 7

const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const keccak = (hex) => '0x' + Buffer.from(keccak_256(Buffer.from(hex.slice(2), 'hex'))).toString('hex');

/** What the three hashes are in `code`, when it is the code of the pinned row `row` but for them; an error says where it is another build. */
export function hashesOf(row, rowCode, code) {
  if (code.length !== rowCode.length) throw new Error(`another build: ${code.length / 2 - 1} bytes, the pinned one has ${rowCode.length / 2 - 1}`);
  const out = {};
  let back = code;
  for (const name of WORDS) {
    const old = row[name].slice(2);
    const at = [];
    for (let i = rowCode.indexOf(old, 2); i >= 0; i = rowCode.indexOf(old, i + 64)) at.push(i);
    if (at.length === 0) throw new Error(`the pinned code does not hold its ${name}`);
    const now = new Set(at.map((i) => code.slice(i, i + 64)));
    if (now.size !== 1) throw new Error(`another build: ${name} is not one value`);
    out[name] = '0x' + [...now][0];
    for (const i of at) back = back.slice(0, i) + old + back.slice(i + 64);
  }
  if (back !== rowCode) {
    let i = 2;
    while (back[i] === rowCode[i]) i++;
    throw new Error(`another build: the code differs at byte ${(i - 2) >> 1}, outside the three program hashes`);
  }
  return out;
}

/** Base's published constructor arguments against the pinned build's and the three hashes that stand in the code. */
export function checkPublished(published, impl, hashes, row) {
  if (published.aggregateVerifier?.toLowerCase() !== impl) throw new Error(`Base's record names ${published.aggregateVerifier}, not ${impl}`);
  const args = published.aggregateVerifierConstructorArgs?.slice(2) ?? '';
  const words = args.match(/.{64}/g) ?? [];
  if (args.length !== 18 * 64) throw new Error('Base\'s record does not have 18 constructor words');
  const n = (v) => BigInt(v).toString(16).padStart(64, '0');
  const pairs = row.interval_pairs;
  const want = [n(row.game_type), n(row.asr), n(row.delayed_weth), n(row.tee_verifier), n(row.zk_verifier), ...WORDS.map((w) => hashes[w].slice(2)), row.config_hash.slice(2),
    n(row.l2_chain_id), n(pairs[0][0]), n(pairs[0][1]), n(pairs[1][0]), n(pairs[1][1]), n(row.protocol_versions), n(row.l2_genesis_block), n(row.l2_genesis_timestamp), n(row.l2_block_time_slow)];
  const bad = want.flatMap((w, i) => (w === words[i] ? [] : [i]));
  if (bad.length > 0) throw new Error(`Base's constructor words ${bad.join(', ')} are not those of the code`);
}

/** The pins text with one more row; rows stand in the order of their code hashes. */
export function withRow(text, codeHash, row) {
  const pins = JSON.parse(text);
  if (JSON.stringify(pins, null, 2) + '\n' !== text) throw new Error('the pins file is not in its own form');
  const rows = pins.base_sepolia.impl_pins;
  if (rows[codeHash]) throw new Error(`${codeHash} is pinned already`);
  pins.base_sepolia.impl_pins = Object.fromEntries(Object.entries({ ...rows, [codeHash]: row }).sort(([a], [b]) => (a < b ? -1 : 1)));
  return JSON.stringify(pins, null, 2) + '\n';
}

/** A row for another implementation of the pinned build. */
export function rowOf(row, impl, hashes, firstGame) {
  const out = { ...row, impl, ...hashes };
  delete out.first_game_created;
  delete out.first_game_dgf_index;
  Object.assign(out, firstGame);
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}

const flags = (argv) => {
  const f = {};
  for (let i = 0; i < argv.length; i++) f[argv[i].slice(2)] = ['--check', '--dry-run'].includes(argv[i]) ? true : argv[++i];
  return f;
};

async function rpc(url, method, params) {
  let why;
  for (let i = 0; i < 6; i++) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(60_000) });
      const b = await r.json();
      if (b.result !== undefined && b.result !== null) return b.result;
      why = JSON.stringify(b.error ?? b);
    } catch (e) {
      why = String(e);
    }
    await new Promise((d) => setTimeout(d, 1000 * (i + 1)));
  }
  throw new Error(`${new URL(url).host} ${method}: ${why}`);
}
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const RECORD = join(here, 'base-games.json');

export function check() {
  const pins = JSON.parse(readFileSync(join(dir, 'finality-pins.json'), 'utf8'));
  const bad = [];
  for (const g of existsSync(RECORD) ? JSON.parse(readFileSync(RECORD, 'utf8')).games : []) {
    const row = pins.base_sepolia.impl_pins[g.code_hash];
    if (row?.impl !== g.impl || row.source !== pins.base_sepolia.impl_pins[g.same_code_as].source || WORDS.some((w) => row[w] !== g[w])) bad.push(g.impl);
  }
  return bad;
}

async function main() {
  const f = flags(process.argv.slice(2));
  if (f.check) {
    const bad = check();
    console.log(bad.length === 0 ? 'the rows of Base\'s games are what base-games.json records' : `differ: ${bad.join(', ')}`);
    process.exit(bad.length === 0 ? 0 : 1);
  }
  if (!f.published || !f.source) throw new Error('--published and --source are needed: Base\'s own record of the rotation');
  const urls = (f.rpc ?? 'https://ethereum-sepolia-rpc.publicnode.com,https://sepolia.gateway.tenderly.co').split(',');
  if (new Set(urls.map((u) => new URL(u).host)).size < 2) throw new Error('two nodes of two hosts are needed');
  const same = async (method, params) => {
    const all = await Promise.all(urls.map((u) => rpc(u, method, params)));
    if (all.some((a) => a !== all[0])) throw new Error(`the nodes differ about ${method} ${params[0]?.to ?? params[0]}`);
    return all[0];
  };
  const call = (data) => same('eth_call', [{ to: FACTORY, data: '0x' + data }, 'latest']);
  const impl = (f.impl ?? '0x' + (await call('1b685b9e' + word(TYPE))).slice(-40)).toLowerCase();
  const text = readFileSync(join(dir, 'finality-pins.json'), 'utf8');
  const pinned = Object.entries(JSON.parse(text).base_sepolia.impl_pins).filter(([, r]) => r.role === 'game_impl');
  const code = await same('eth_getCode', [impl, 'latest']);
  const codeHash = keccak(code);
  let found;
  const why = [];
  for (const [hash, row] of pinned) {
    if (!row.protocol_versions) continue; // the 0.2.0 build took other arguments
    const rowCode = await same('eth_getCode', [row.impl, 'latest']);
    if (keccak(rowCode) !== hash) throw new Error(`the nodes give another code for the pinned ${row.impl}`);
    try {
      found = { hash, row, hashes: hashesOf(row, rowCode, code) };
      break;
    } catch (e) {
      why.push(`${row.impl}: ${e.message}`);
    }
  }
  if (!found) throw new Error(`${impl} (${codeHash}) is no pinned build. Build and read its source first.\n${why.join('\n')}`);
  const published = await (await fetch(f.published)).json();
  checkPublished(published, impl, found.hashes, found.row);
  // the first game with it: games are listed by creation, and a rotation is between two of them
  const implOf = async (i) => {
    const g = await call('bb8aa1fc' + word(i)); // gameAtIndex: type, timestamp, proxy
    const proxy = '0x' + g.slice(-40);
    return { created: Number(BigInt('0x' + g.slice(66, 130))), impl: '0x' + (await same('eth_getCode', [proxy, 'latest'])).slice(2 + 65 * 2, 2 + 85 * 2) };
  };
  const order = [...pinned.map(([, r]) => r)].sort((a, b) => (a.first_game_dgf_index ?? 0) - (b.first_game_dgf_index ?? 0));
  const known = order.map((r) => r.impl);
  let lo = Math.max(...order.map((r) => r.first_game_dgf_index ?? 0));
  let hi = Number(BigInt(await call('4d1975b4'))) - 1;
  const before = async (i) => known.includes((await implOf(i)).impl);
  let firstGame = {};
  if (!(await before(hi))) { // else no game has it yet
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (await before(mid)) lo = mid; else hi = mid;
    }
    const first = await implOf(hi);
    if (first.impl !== impl) throw new Error(`the first game after those of the pinned builds has ${first.impl}: add that one first`);
    firstGame = { first_game_created: first.created, first_game_dgf_index: hi };
  }
  const row = rowOf(found.row, impl, found.hashes, firstGame);
  const next = withRow(text, codeHash, row);
  const old = sha256(text);
  const now = sha256(next);
  console.log(JSON.stringify({ impl, codeHash, same_code_as: found.hash, ...found.hashes, ...firstGame, base_sha256: old, new_sha256: now }, null, 2));
  if (f['dry-run']) return;
  const record = existsSync(RECORD) ? JSON.parse(readFileSync(RECORD, 'utf8')) : { games: [] };
  record.games.push({ impl, code_hash: codeHash, same_code_as: found.hash, ...found.hashes, ...firstGame, published: f.published, source: f.source, hosts: urls.map((u) => new URL(u).host),
    read_at_block: Number(BigInt(await rpc(urls[0], 'eth_blockNumber', []))), at: new Date().toISOString(), base_sha256: old, new_sha256: now });
  writeFileSync(join(dir, 'finality-pins.json'), next);
  writeFileSync(RECORD, JSON.stringify(record, null, 2) + '\n');
  execFileSync(process.execPath, [join(here, '..', 'gen-pins-embedded.mjs')]);
  const ts = join(dir, 'pins.ts');
  writeFileSync(ts, readFileSync(ts, 'utf8').replace(old, now));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
