/** 7.2: the address of a kernel follows from its construction. */
import { ascii, concat, keccak, unhex, tail20, sha256, type Hex } from '../bytes.js';
import type { KernelBuild } from '../release.js';
import { abiBytes, abiTuple, w32 } from './abi.js';

/** Annex A.4: the URLs that the kernel takes. The shortest that fits the pattern has 9 characters. */
export function kernelUrlOk(u: string): boolean {
  if (u.length > 255) return false;
  const m = /^acc:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)*)\/(.+)$/.exec(u);
  return m !== null && m[2]!.split('/').every((x) => /^[a-z0-9\-._~$&+=:@]+$/.test(x) && /[^.]/.test(x));
}

/** The account id that a leaf holds: of the URL without `acc://`. */
export const accountId = (url: string): Hex => sha256(ascii(url.slice(6)));

export interface Construction { salt: Hex; principalUrl: string; controlUrl: string; launchVerifiers: readonly Hex[]; launchCodeHashes: readonly Hex[] }

export const constructorArguments = (k: Construction): Uint8Array =>
  abiTuple([abiBytes(ascii(k.principalUrl)), abiBytes(ascii(k.controlUrl)), ...[k.launchVerifiers, k.launchCodeHashes].map((a) => concat(w32(a.length), ...a.map(w32)))]);

/** CREATE2. */
export function kernelAddress(build: KernelBuild, k: Construction): Hex {
  const code = keccak(concat(unhex(build.creationCode), constructorArguments(k)));
  return tail20(keccak(concat(Uint8Array.of(0xff), unhex(build.deployer), unhex(k.salt), unhex(code))));
}
