#!/usr/bin/env node
// Asks the real DerivationV1.sol for the leaf of every case of test/helpers/derivation-cases.ts and records its answers.
//   node tools/zkev/derivation_sol.mjs <DerivationV1.sol> <solc 0.8.28> [port]      writes tools/zkev/sources/derivation.json
// needs: anvil on PATH. Uses only localhost.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { casesHash, derivationCases, SEED, SHARED, sharedCases } from '../../test/helpers/derivation-cases.ts';

const [sol, solc, port = '18546'] = process.argv.slice(2);
const root = new URL('../../', import.meta.url);
const source = readFileSync(sol);
const ASK = `// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;
import "D.sol";
contract Ask {
  function ask(bytes calldata i, bytes32[] calldata o, bytes32 t, bytes32 a, address k, uint256 c) external pure returns (bool, bytes32, bytes32, uint64) {
    return DerivationV1.derive(i, o, t, a, k, c);
  }
}`;
const out = JSON.parse(execFileSync(solc, ['--standard-json'], { input: JSON.stringify({
  language: 'Solidity', sources: { 'D.sol': { content: source.toString() }, 'Ask.sol': { content: ASK } },
  settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: 'shanghai', outputSelection: { 'Ask.sol': { Ask: ['evm.bytecode.object', 'evm.methodIdentifiers'] } } },
}) }));
const bad = (out.errors ?? []).filter((e) => e.severity === 'error');
if (bad.length) throw new Error(bad[0].formattedMessage);
const { evm } = out.contracts['Ask.sol'].Ask;
const selector = Object.values(evm.methodIdentifiers)[0];

const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const data = (c) => {
  const index = c.index.slice(2);
  const body = word(index.length / 2) + index.padEnd(Math.ceil(index.length / 64) * 64, '0');
  return '0x' + selector + word(192) + word(192 + body.length / 2) + c.txHash.slice(2) + c.accountId.slice(2) + word(c.kernel) + word(c.chainId) + body + word(c.others.length) + c.others.map((x) => x.slice(2)).join('');
};
const rpc = async (method, ...params) => {
  const r = await (await fetch(`http://127.0.0.1:${port}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
  if (r.error) throw new Error(method + ': ' + r.error.message);
  return r.result;
};
const cases = [...sharedCases(readFileSync(new URL(SHARED, root), 'utf8')), ...derivationCases()];
const anvil = spawn('anvil', ['--port', port, '--silent'], { stdio: 'ignore' });
try {
  const soon = async (f) => {
    for (let i = 0; ; i++) {
      const r = await f().catch((e) => { if (i > 100) throw e; });
      if (r) return r;
      if (i > 100) throw new Error('anvil gives no answer');
      await new Promise((done) => setTimeout(done, 200));
    }
  };
  await soon(() => rpc('eth_chainId'));
  const [from] = await rpc('eth_accounts');
  const tx = await rpc('eth_sendTransaction', { from, data: '0x' + evm.bytecode.object, gas: '0x7a1200' });
  const { contractAddress: to } = await soon(() => rpc('eth_getTransactionReceipt', tx));
  const answers = [];
  for (const c of cases) {
    const r = await rpc('eth_call', { to, data: data(c), gas: '0x1c9c380' }, 'latest');
    const w = r.slice(2).match(/.{64}/g);
    answers.push(BigInt('0x' + w[0]) === 1n ? { leaf: '0x' + w[1], entryHash: '0x' + w[2] } : null);
  }
  writeFileSync(new URL('tools/zkev/sources/derivation.json', root), JSON.stringify({
    what: 'answers of DerivationV1.derive, compiled with solc 0.8.28, on a local anvil. null: no leaf', contractSha256: createHash('sha256').update(source).digest('hex'), seed: SEED, casesSha256: casesHash(cases), answers,
  }, null, 1) + '\n');
  console.log(`${answers.length} cases, ${answers.filter(Boolean).length} with a leaf`);
} finally {
  anvil.kill();
}
