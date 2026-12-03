// Unit test for client/roots.js: the two roots TACIT writes to Elysium.
import { genesisAcc, apply, stateRoot, merkleRoot } from '../client/roots.js'; import { sha3_256 } from '@noble/hashes/sha3'; import { bytesToHex as hex, hexToBytes as un, concatBytes as cat } from '@noble/hashes/utils';
let pass = 0, fail = 0; const ok = (c, m) => { if (c) { pass++; console.log('PASS', m); } else { fail++; console.log('FAIL', m); } };
const L = (n) => hex(sha3_256(new Uint8Array([n]))), O = (n) => L(n) + L(n + 100);
ok(merkleRoot([L(1)]) === L(1), 'one leaf is its own root');
ok(merkleRoot([L(1), L(2)]) === hex(sha3_256(cat(un(L(1)), un(L(2))))), 'two leaves hash together');
ok(merkleRoot([L(1), L(2), L(3)]) === hex(sha3_256(cat(sha3_256(cat(un(L(1)), un(L(2)))), un(L(3))))), 'an odd leaf is carried up');
ok(merkleRoot([L(1), L(2)]) !== merkleRoot([L(2), L(1)]), 'order matters');
const g = genesisAcc(), a = apply(g, [O(1), O(2)], [L(9)]);
ok(a.nOut === 2 && a.nKi === 1 && g.nOut === 0, 'apply counts and does not change its input');
ok(stateRoot(apply(apply(g, [O(1)], []), [O(2)], [L(9)])) === stateRoot(a), 'applying in two steps gives the same state root');
ok(stateRoot(apply(g, [O(2), O(1)], [L(9)])) !== stateRoot(a), 'reordering outputs changes the state root');
ok(stateRoot(apply(g, [O(1), O(2)], [])) !== stateRoot(a), 'dropping a key image changes the state root');
ok(stateRoot(apply(g, [O(1), O(2)], [L(8)])) !== stateRoot(a), 'changing a key image changes the state root');
ok(/^[0-9a-f]{64}$/.test(stateRoot(g)) && stateRoot(g) !== '0'.repeat(64), 'the empty state has a non-zero root');
console.log(`\n${fail ? 'FAILED' : 'ALL PASS'} (${pass}/${pass + fail})`); process.exit(fail ? 1 : 0);
