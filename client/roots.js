// What TACIT writes to Elysium, and how to recompute it. Shared by the sequencer and the browser.
//
//   blocksRoot  SHA3-256 Merkle root of the block hashes in a batch
//   stateRoot   SHA3-256 of two running fingerprints and two counters after the batch's last block:
//                 outputs    every one-time address, amount commitment and asset tag ever created, in order
//                 keyImages  every key image ever spent, in order
//
// Each fingerprint is a hash chain: next = SHA3-256(previous ‖ item). Nobody can rewrite, drop or reorder
// an output or a spend without changing every state root after it.
import { sha3_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes, concatBytes, utf8ToBytes } from '@noble/hashes/utils';

const h = (b) => bytesToHex(sha3_256(b));
const u64 = (n) => { const o = new Uint8Array(8); let x = BigInt(n); for (let i = 7; i >= 0; i--) { o[i] = Number(x & 255n); x >>= 8n; } return o; };
export const genesisAcc = () => ({ out: h(utf8ToBytes('tacit/outputs')), ki: h(utf8ToBytes('tacit/key-images')), nOut: 0, nKi: 0 });
export const outLeaf = (o) => o.P + o.C + (o.a ? Number(o.a).toString(16).padStart(2, '0') : '');   // 64 bytes as hex, plus one asset byte when the output is not TACIT
// returns a new accumulator after appending outputs (hex P‖C) and key images (hex), in order
export function apply(acc, outs, kis) {
  let out = acc.out, ki = acc.ki;
  for (const l of outs) out = h(concatBytes(hexToBytes(out), hexToBytes(l)));
  for (const k of kis) ki = h(concatBytes(hexToBytes(ki), hexToBytes(k)));
  return { out, ki, nOut: acc.nOut + outs.length, nKi: acc.nKi + kis.length };
}
export const stateRoot = (acc) => h(concatBytes(hexToBytes(acc.out), hexToBytes(acc.ki), u64(acc.nOut), u64(acc.nKi)));
// Merkle root over 32-byte leaves given as hex. A level with an odd count carries its last node up unchanged.
export function merkleRoot(hexLeaves) {
  if (!hexLeaves.length) return '0'.repeat(64);
  let level = hexLeaves.map(hexToBytes);
  while (level.length > 1) { const next = []; for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? sha3_256(concatBytes(level[i], level[i + 1])) : level[i]); level = next; }
  return bytesToHex(level[0]);
}
