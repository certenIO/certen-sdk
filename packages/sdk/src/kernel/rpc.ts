/**
 * A KernelEvmReader over the caller's own JSON-RPC nodes, one per chain, hardened as every EVM read in this SDK is (evm-rpc.ts): the URL is
 * treated as a secret, `eth_chainId` must equal the chain before anything is believed, and an unreadable answer is an error, never a zero.
 */
import { evmRpcCall, readEvmChainId } from '../evm-rpc.js';
import { address20, kernelFail, KERNEL_ERROR_CODES, type Hex } from './wire.js';
import { bytesToHex, utf8 } from '../bytes.js';
import { keccak256 } from '../execution-proof.js';
import type { KernelEvmReader } from './build.js';

export function kernelEvmReaderFromRpc(rpcByChainId: Record<string, string>, opts: { fetch?: typeof fetch; timeoutMs?: number } = {}): KernelEvmReader {
  const checked = new Map<string, Promise<void>>();
  const options = (chainId: bigint) => {
    const rpc = rpcByChainId[chainId.toString()];
    if (!rpc) kernelFail(KERNEL_ERROR_CODES.epoch, `no node was given for chain ${chainId}`);
    return { rpc, ...(opts.fetch ? { fetch: opts.fetch } : {}), ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}) };
  };
  const ready = (chainId: bigint) => {
    const k = chainId.toString();
    if (!checked.has(k)) {
      checked.set(k, readEvmChainId(options(chainId)).then((actual) => {
        if (BigInt(actual) !== chainId) kernelFail(KERNEL_ERROR_CODES.epoch, `the node given for chain ${chainId} is chain ${actual}`);
      }));
    }
    return checked.get(k)!;
  };
  return {
    async call(chainId, to, data) {
      await ready(chainId);
      return String(await evmRpcCall(options(chainId), 'eth_call', [{ to, data }, 'latest'])) as Hex;
    },
    async getCode(chainId, address) {
      await ready(chainId);
      return String(await evmRpcCall(options(chainId), 'eth_getCode', [address, 'latest'])) as Hex;
    },
  };
}

const VERIFIERS_SELECTOR: Hex = `0x${bytesToHex(keccak256(utf8('verifiers()')).subarray(0, 4))}`;
/** The verifiers that a kernel has now, by its own `verifiers()`: four places, the empty ones left out. */
export async function readKernelVerifiers(evm: KernelEvmReader, chainId: bigint | number | string, kernel: string): Promise<string[]> {
  const raw = String(await evm.call(BigInt(chainId), address20(kernel, 'kernel'), VERIFIERS_SELECTOR)).toLowerCase();
  // address[4] and bytes32[4]
  const words = /^0x[0-9a-f]{512}$/.test(raw) ? raw.slice(2).match(/.{64}/g)! : [];
  const set = words.slice(0, 4);
  if (set.length !== 4 || !set.every((w) => w.startsWith('0'.repeat(24)))) return kernelFail(KERNEL_ERROR_CODES.epoch, `${kernel} on chain ${chainId} does not answer verifiers() as a kernel account does`);
  const has = set.map((w) => `0x${w.slice(24)}`).filter((a) => a !== `0x${'00'.repeat(20)}`);
  // A kernel begins with one and never lets the last one go, so none is no answer of a kernel.
  return has.length > 0 ? has : kernelFail(KERNEL_ERROR_CODES.epoch, `${kernel} on chain ${chainId} answers verifiers() with none, and a kernel account always has one`);
}
