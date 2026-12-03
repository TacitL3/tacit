// Unit test for the DEX rules in client/rct.js: asset tags, per-asset balance, private swaps and their tamper cases.
import * as K from '../client/rct.js';
import { outLeaf } from '../client/roots.js';
let pass = 0, fail = 0; const ok = (c, m) => { if (c) { pass++; console.log('PASS', m); } else { fail++; console.log('FAIL', m); } };
const t0 = Date.now(), U = K.UNIT;
const alice = K.wallet(), eve = K.wallet();

// a small chain: 40 TACIT outputs and 40 tUSD outputs (asset 1), all clear like issuance. Alice owns one of each.
const outs = []; const r0 = K.rand(), R0 = K.ph(K.G.multiply(r0));
for (let i = 0; i < 80; i++) { const a = i < 40 ? 0 : 1, mine = i === 7 || i === 55, m = K.makeOutput(mine ? alice.address : K.wallet().address, mine ? 500n * U : 100n * U, i, r0, true); outs.push({ ...m.o, ...(a ? { a } : {}), clear: true, R: R0, i }); }
const getOut = (g) => outs[g] && { P: outs[g].P, C: outs[g].C, ...(outs[g].a ? { a: outs[g].a } : {}) };
const decoys = (avoid, a) => { const s = new Set([avoid]), d = []; while (d.length < 15) { const g = (a ? 40 : 0) + Math.floor(Math.random() * 40); if (s.has(g)) continue; s.add(g); d.push({ gidx: g, ...getOut(g) }); } return d; };
const own = (g) => { const s = K.scan(alice, outs[g], outs[g].R, outs[g].i); return { ...s, a: outs[g].a || 0, gidx: g, P: outs[g].P, C: outs[g].C, decoys: decoys(g, outs[g].a || 0) }; };
const tacit = own(7), usd = own(55), FEE = 10_000n, none = () => false;
ok(tacit.v === 500n * U && usd.v === 500n * U, 'alice holds 500 TACIT and 500 tUSD');

// constant product with 0.3% kept by the pool
const ra = 2_000_000n * U, rb = 500_000n * U, got = K.swapOut(ra, rb, 100n * U);
ok(got > 0n && got < 25n * U && got > 24_900_000n, `100 TACIT buys ${Number(got) / 1e6} tUSD at a pool rate of 0.25`);
ok((ra + 100n * U) * (rb - got) >= ra * rb, 'the pool never ends a swap with less than it started with');

// swap TACIT for tUSD: 100 TACIT goes to the pool in the open, the change stays sealed
const sw = K.buildTx([tacit], [{ address: alice.address, v: 500n * U - 100n * U - FEE }], FEE, { pool: 0, from: 0, amt: 100n * U, min: got * 99n / 100n, address: alice.address });
ok(K.verifyTx(sw, getOut, none) === null, 'a swap of TACIT verifies: ' + K.verifyTx(sw, getOut, none));
ok(sw.swap.amt === String(100n * U) && sw.vin[0].ring.length === 16, 'the swap shows its size and a ring of 16, not the trader');
ok(!JSON.stringify(sw).includes(alice.address.slice(4, 24)), 'the swap carries no address');
// the block pays the result to swap.P as a clear output at index vout.length; only alice can find it
const paid = { P: sw.swap.P, C: K.ph(K.commit(1n, got)), amt: String(got), a: 1, clear: true };
const mine = K.scan(alice, paid, sw.R, sw.vout.length);
ok(mine && mine.v === got, 'alice finds the pool payment with her view key');
ok(!K.scan(eve, paid, sw.R, sw.vout.length), 'nobody else can tell whose payment it is');
ok(K.keyImage(mine.x, paid.P).length === 64, 'and she can spend it later (key image derives)');
const s2 = JSON.parse(JSON.stringify(sw)); s2.swap.amt = String(90n * U); ok(K.verifyTx(s2, getOut, none) !== null, 'changing the swap amount breaks it');
const s3 = JSON.parse(JSON.stringify(sw)); s3.swap.min = '1'; ok(K.verifyTx(s3, getOut, none) !== null, 'lowering the minimum breaks the signatures');
const s4 = JSON.parse(JSON.stringify(sw)); s4.swap.P = K.ph(K.G.multiply(K.rand())); ok(K.verifyTx(s4, getOut, none) !== null, 'redirecting the payout breaks the signatures');
const s5 = JSON.parse(JSON.stringify(sw)); s5.swap.from = 1; ok(K.verifyTx(s5, getOut, none) !== null, 'claiming the swap paid in another asset breaks it');

// swap tUSD for TACIT: the tUSD input and the TACIT fee input balance separately
const sw2 = K.buildTx([usd, tacit], [{ address: alice.address, v: 300n * U, a: 1 }, { address: alice.address, v: 500n * U - FEE }], FEE, { pool: 0, from: 1, amt: 200n * U, min: 1n, address: alice.address });
ok(K.verifyTx(sw2, getOut, none) === null, 'a swap of tUSD with a TACIT fee verifies: ' + K.verifyTx(sw2, getOut, none));
ok(sw2.vin[0].a === 1 && sw2.vin[1].a === undefined && sw2.vout[0].a === 1, 'inputs and outputs carry their asset tag');

// an asset cannot turn into another one
const c1 = JSON.parse(JSON.stringify(sw2)); delete c1.vout[0].a; ok(K.verifyTx(c1, getOut, none) !== null, 'relabelling a tUSD output as TACIT breaks it');
const c2 = JSON.parse(JSON.stringify(sw2)); c2.vin[0].ring[0] = c2.vin[0].ring[0] < 40 ? 41 : 3; ok(K.verifyTx(c2, getOut, none) !== null, 'a ring cannot mix assets');
let threw = false; try { K.buildTx([usd, tacit], [{ address: alice.address, v: 500n * U, a: 0 }, { address: alice.address, v: 500n * U - FEE, a: 1 }], FEE); } catch { threw = true; } ok(threw, 'the wallet refuses to build a payment that mixes assets up');
// a plain tUSD payment
const pay = K.buildTx([usd, tacit], [{ address: eve.address, v: 120n * U, a: 1 }, { address: alice.address, v: 380n * U, a: 1 }, { address: alice.address, v: 500n * U - FEE }], FEE);
ok(K.verifyTx(pay, getOut, none) === null, 'a private tUSD payment verifies');
const es = K.scan(eve, pay.vout[0], pay.R, 0); ok(es && es.v === 120n * U, 'the receiver reads 120 tUSD');
// state leaves: TACIT leaves are unchanged, other assets add one byte
ok(outLeaf(outs[0]).length === 128 && outLeaf(outs[50]).length === 130 && outLeaf(outs[50]).endsWith('01'), 'the state root commits to the asset of every output');
console.log(`\n${fail ? 'FAILED' : 'ALL PASS'} (${pass}/${pass + fail}) in ${Date.now() - t0} ms`); process.exit(fail ? 1 : 0);
