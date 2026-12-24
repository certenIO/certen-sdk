// Can every stored header of each light client be reached from its checkpoint by step proofs that are public call data?
// Reads the light clients' events and the transactions that made them. One provider per chain (a second one when the first fails).
// usage: node steps_onchain.mjs <release-list.json> <release id> <out.json> [chainId ...]
import fs from 'node:fs';
import { keccak_256 } from '@noble/hashes/sha3';

const PROVIDERS = {
  84532: ['https://base-sepolia.gateway.tenderly.co', 'https://base-sepolia-rpc.publicnode.com'],
  11155111: ['https://sepolia.gateway.tenderly.co', 'https://ethereum-sepolia-rpc.publicnode.com'],
  421614: ['https://arbitrum-sepolia.gateway.tenderly.co', 'https://arbitrum-sepolia-rpc.publicnode.com'],
  2017: ['https://node1.telcoin.network', 'https://rpc.adiri.tel'],
};
const keccak = (s) => '0x' + Buffer.from(keccak_256(Buffer.from(s))).toString('hex');
const HEAD = keccak('HeadUpdated(uint64,bytes32,bytes32,uint64,uint32,bytes32,bytes32)');
const BACK = keccak('HeaderBackfilled(uint64,uint64,bytes32,bytes32,uint64,uint32,bytes32,bytes32)');
const SEL = [keccak('update(bytes,bytes,bytes)').slice(0, 10), keccak('backfill(bytes,bytes,bytes)').slice(0, 10)];

async function once(url, method, params) {
  const r = await fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(30000),
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const j = await r.json();
  if (j.error) throw new Error(JSON.stringify(j.error).slice(0, 200));
  if (j.result == null) throw new Error('empty answer');
  return j.result;
}
async function rpc(chain, method, params, tries = 4) {
  let last;
  for (let i = 0; i < tries; i++) {
    for (const u of PROVIDERS[chain]) {
      try { return await once(u, method, params); } catch (e) { last = e; }
    }
    await new Promise((s) => setTimeout(s, 700 * (i + 1)));
  }
  throw new Error(`${chain} ${method}: ${last.message}`);
}
const hex = (n) => '0x' + n.toString(16);

const [list, id, out, ...only] = process.argv.slice(2);
const rows = JSON.parse(fs.readFileSync(list, 'utf8')).releases.find((r) => r.id === id).deployments;
const result = { readAt: new Date().toISOString(), release: id, lightClients: [] };
for (const chain of [...new Set(rows.map((r) => r.chainId))].filter((c) => !only.length || only.includes(c))) {
  const mine = rows.filter((r) => r.chainId === chain);
  const since = Math.min(...mine.map((r) => Number(r.checkpoint.timeSeconds)));
  const tip = Number(await rpc(chain, 'eth_blockNumber', []));
  let a = 0, b = tip; // the first block at or after the oldest checkpoint
  while (a < b) {
    const m = (a + b) >> 1;
    if (Number((await rpc(chain, 'eth_getBlockByNumber', [hex(m), false])).timestamp) < since) a = m + 1; else b = m;
  }
  const logs = [];
  for (let from = a, size = 500000; from <= tip;) {
    const to = Math.min(tip, from + size - 1);
    try {
      logs.push(...await rpc(chain, 'eth_getLogs', [{ address: mine.map((r) => r.lightClient), topics: [[HEAD, BACK]], fromBlock: hex(from), toBlock: hex(to) }], size > 1000 ? 1 : 5));
      from = to + 1;
      size = Math.min(500000, size * 2);
    } catch (e) {
      if (size <= 1000) throw e;
      size = Math.max(1000, size >> 2);
    }
  }
  for (const r of mine) {
    const ev = logs.filter((l) => l.address.toLowerCase() === r.lightClient)
      .sort((x, y) => Number(x.blockNumber) - Number(y.blockNumber) || Number(x.logIndex) - Number(y.logIndex));
    const reached = new Set([r.checkpoint.height]);
    const n = { partition: r.partition, chainId: chain, lightClient: r.lightClient, fromBlock: a, toBlock: tip, updates: 0, backfills: 0, direct: 0, aggregate: 0, gaps: [], head: r.checkpoint.height };
    for (const l of ev) {
      const to = BigInt(l.topics[1]).toString();
      const t = await rpc(chain, 'eth_getTransactionByHash', [l.transactionHash]);
      n[l.topics[0] === HEAD ? 'updates' : 'backfills']++;
      const data = t.input.slice(10);
      const word = (i) => BigInt('0x' + data.slice(64 * i, 64 * i + 64));
      let ok = t.to?.toLowerCase() === r.lightClient && SEL.includes(t.input.slice(0, 10)) && word(0) === 96n;
      const len = ok ? Number(word(3)) : 0;
      ok = ok && (len === 512 || len === 480);
      if (ok) {
        n.direct++;
        if (len === 480) n.aggregate++;
        const from = word(4 + 3).toString();
        if (reached.has(from) && word(4 + 8).toString() === to) reached.add(to);
        else n.gaps.push({ to, from, tx: l.transactionHash });
      } else n.gaps.push({ to, tx: l.transactionHash, why: 'not a direct call' });
      if (l.topics[0] === HEAD) n.head = to;
    }
    n.everyHeaderReached = n.gaps.length === 0;
    result.lightClients.push(n);
    console.log(JSON.stringify({ ...n, gaps: n.gaps.length }));
  }
}
fs.writeFileSync(out, JSON.stringify(result, null, 1) + '\n');
