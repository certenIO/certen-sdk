/**
 * A KernelEvmReader over the caller's own JSON-RPC nodes, one per chain, hardened as every EVM read in this SDK is (evm-rpc.ts): the URL is
 * treated as a secret, `eth_chainId` must equal the chain before anything is believed, and an unreadable answer is an error, never a zero.
 */
import { evmRpcCall, readEvmChainId } from '../evm-rpc.js';
import { kernelFail, KERNEL_ERROR_CODES, type Hex } from './wire.js';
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
