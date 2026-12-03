// TACIT sequencer: a private layer 3 that settles to Elysium.
//   Every transaction is private: 16-member MLSAG ring signatures with key images, one-time stealth outputs,
//   Pedersen-committed amounts with range proofs. The sequencer orders transactions it cannot read.
//   Blocks are grouped into batches; each batch is written to the TacitSettlement contract on Elysium as two hashes.
// One process serves the chain API, the explorer, the browser wallet and the site.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import * as K from '../client/rct.js'; import { Worker } from 'node:worker_threads';
import { genesisAcc, apply, stateRoot, outLeaf } from '../client/roots.js'; import { createSettlement } from './settle.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), CLIENT = path.join(ROOT, 'client');
const PORT = +process.env.PORT || 8354, DATA = process.env.DATA_PATH || path.join(ROOT, 'data.json');
const TICK_SEC = +process.env.TICK_SEC || 3, HEARTBEAT_SEC = +process.env.HEARTBEAT_SEC || 30, MIN_FEE = 10_000n;   // a block as soon as there is a transaction, and at least one every HEARTBEAT_SEC
const TACIT_CA = process.env.TACIT_CA || '', SITE = process.env.SITE_URL || 'https://tacitl3.xyz';
const FAUCET = 25n * K.UNIT, MATURITY = 1, ISSUE = 100n * K.UNIT, BOT_MS = +process.env.BOT_MS || 45_000;
const now = () => Date.now(), big = (x) => BigInt(x);
// ---------- the native DEX: assets and pools ----------
// TACIT plus two testnet assets. Each pool holds TACIT against one asset; the reserves and the size of every swap are public
// (a pool cannot price a trade it cannot see), the trader, the destination and the change are not.
const ASSETS = [{ id: 0, sym: 'TACIT', name: 'TACIT' }, { id: 1, sym: 'tUSD', name: 'Testnet dollar' }, { id: 2, sym: 'tHYPE', name: 'Testnet HYPE' }];
const POOL_SEED = [{ id: 0, a: 0, b: 1, ra: 2_000_000n * K.UNIT, rb: 500_000n * K.UNIT }, { id: 1, a: 0, b: 2, ra: 2_000_000n * K.UNIT, rb: 12_500n * K.UNIT }];
const DEX_GRANT = { 1: 5_000n * K.UNIT, 2: 125n * K.UNIT };          // what each of the 48 first outputs of a new asset holds (they go to the node's wallets, which trade)
const freshDex = () => ({ pools: POOL_SEED.map((p) => ({ id: p.id, a: p.a, b: p.b, ra: String(p.ra), rb: String(p.rb), vol: '0', swaps: 0 })), trades: [], swaps: 0, since: 0 });
const sym = (a) => ASSETS[a]?.sym || '?';

// ---------- state ----------
const fresh = () => ({ base: 1, era: 0, blocks: [], outs: [], kis: {}, txs: {}, issued: '0', acc: genesisAcc() });
let S = { ...fresh(), seeds: null, faucet: {} };
try { S = { ...S, ...JSON.parse(fs.readFileSync(DATA, 'utf8')) }; } catch {}
if (!S.seeds) S.seeds = Array.from({ length: 7 }, () => K.wallet().seed);
const W = S.seeds.map((s) => K.wallet(s));                             // W[0] is the faucet, the rest keep the chain busy
let mempool = [], saveT = 0;
const save = () => { if (saveT) return; saveT = setTimeout(() => { saveT = 0; try { fs.mkdirSync(path.dirname(DATA), { recursive: true }); fs.writeFileSync(DATA + '.tmp', JSON.stringify(S)); fs.renameSync(DATA + '.tmp', DATA); } catch (e) { console.error('save failed (' + DATA + '): ' + e.message); } }, 1500); };
// heavy proof work runs on a worker thread so a ring signature never stalls the API
const worker = new Worker(new URL('./worker.js', import.meta.url)), jobs = new Map(); let jobId = 0;
worker.on('message', ({ id, ok, err }) => { const j = jobs.get(id); jobs.delete(id); err ? j[1](err) : j[0](ok); });
const work = (op, ...args) => new Promise((ok, no) => { const id = ++jobId; jobs.set(id, [ok, no]); worker.postMessage({ id, op, args }); });
const reserved = new Set();
const tip = () => S.blocks[S.blocks.length - 1], height = () => S.base + S.blocks.length - 1, blk = (h) => S.blocks[h - S.base];
const getOut = (g) => S.outs[g] && { P: S.outs[g].P, C: S.outs[g].C, ...(S.outs[g].a ? { a: S.outs[g].a } : {}) };
const rejected = new Map();                                           // swaps the block could not fill at the trader's minimum
const spent = (ki) => !!S.kis[ki] || mempool.some((t) => t.vin.some((v) => v.ki === ki));

const settle = createSettlement(S, { batchBlocks: process.env.BATCH_BLOCKS, rpc: process.env.ELYSIUM_RPC ?? 'https://rpc.elysium.kinetiq.xyz', contract: process.env.SETTLEMENT_ADDR, key: process.env.SETTLE_KEY,
  chainId: process.env.ELYSIUM_CHAIN_ID, explorer: process.env.ELYSIUM_EXPLORER ?? 'https://explorer.elysium.kinetiq.xyz', dirty: save });

// ---------- server-held wallets scan the chain like any wallet ----------
let owned = W.map(() => []);                                          // [{g,v,mask,x,ki}]
function scanOut(g) { const o = S.outs[g]; W.forEach((w, k) => { const r = K.scan(w, o, o.R, o.i); if (r) owned[k].push({ g, a: o.a || 0, v: r.v, mask: r.mask, x: r.x, ki: K.keyImage(r.x, o.P) }); }); }
function balance(k, a = 0) { return owned[k].filter((u) => u.a === a && !S.kis[u.ki]).reduce((s, u) => s + u.v, 0n); }
function decoys(avoid, n = 15, a = 0) { const pool = S.outs.map((o, g) => g).filter((g) => (S.outs[g].a || 0) === a && (height() - S.outs[g].h >= MATURITY || S.outs.length < 200));
  const s = new Set(avoid), d = []; let tries = 0; while (d.length < n && tries++ < 5000) { const g = pool[Math.floor(Math.random() * pool.length)]; if (s.has(g)) continue; s.add(g); d.push({ gidx: g, ...getOut(g) }); } if (d.length < n) throw 'not enough outputs for a ring yet'; return d; }
// pay v of asset a to an address, or (swap) hand v of asset a to a pool and take the result on a one-time key of this wallet. The fee is always TACIT.
async function walletSend(k, address, v, a = 0, swap = null) {
  const fee = MIN_FEE, inflight = new Set(mempool.flatMap((t) => t.vin.map((x) => x.ki))); v = big(v);
  const take = (as, need) => { const utxo = owned[k].filter((u) => u.a === as && !S.kis[u.ki] && !inflight.has(u.ki) && !reserved.has(u.ki) && height() - S.outs[u.g].h >= MATURITY).sort((x, y) => (x.v > y.v ? -1 : 1));
    const pick = []; let sum = 0n; for (const u of utxo) { if (pick.length >= 4 || sum >= need) break; pick.push(u); sum += u.v; } if (sum < need) throw k === 0 ? 'faucet is refilling, try again in a minute' : 'not enough ' + sym(as); return [pick, sum - need]; };
  const parts = a === 0 ? [[0, ...take(0, v + fee)]] : [[a, ...take(a, v)], [0, ...take(0, fee)]], pick = parts.flatMap((p) => p[1]);
  const outs = swap ? [] : [{ address, v, a }]; for (const [as, , change] of parts) if (change > 0n) outs.push({ address: W[k].address, v: change, a: as });
  const ins = pick.map((u) => ({ v: u.v, mask: u.mask, x: u.x, a: u.a, gidx: u.g, P: S.outs[u.g].P, C: S.outs[u.g].C, decoys: decoys([u.g], 15, u.a) }));
  pick.forEach((u) => reserved.add(u.ki));
  try { return await work('build', ins, outs, fee, swap ? { pool: swap.pool, from: a, amt: String(v), min: String(swap.min), address: W[k].address } : null); } finally { pick.forEach((u) => reserved.delete(u.ki)); }
}

// ---------- blocks ----------
const header = (b) => JSON.stringify({ h: b.height, prev: b.prev, ts: b.ts, root: b.root, state: b.state });
function addOutput(o, R, i, h, txid, clear, leaves) { const g = S.outs.length; S.outs.push({ P: o.P, C: o.C, amt: o.amt, ...(o.a ? { a: o.a } : {}), ...(clear ? { clear: true } : {}), R, i, h, txid }); leaves.outs.push(outLeaf(o)); scanOut(g); }
function addOutputs(txid, tx, h, clear, leaves) { tx.vout.forEach((o, i) => addOutput(o, tx.R, i, h, txid, clear, leaves)); }
const side = (p, from) => (from === p.a ? ['ra', 'rb', p.b] : ['rb', 'ra', p.a]);
// The sequencer builds one block: an issuance to the testnet faucet (amount public), then every waiting private transaction.
function produce() {
  const h = S.base + S.blocks.length, first = S.blocks.length === 0, r = K.rand(), open = !S.dex; if (open) S.dex = { ...freshDex(), since: h };
  // swaps fill in order against the pools; one that would pay less than the trader's minimum is left out and spends nothing
  const res = S.dex.pools.map((p) => ({ ra: big(p.ra), rb: big(p.rb) })), fills = new Map(), txs = [];
  for (const t of mempool.slice(0, 20)) { if (!t.vin.every((v) => !S.kis[v.ki])) continue;
    if (t.swap) { const p = S.dex.pools[t.swap.pool], q = res[t.swap.pool], [kin, kout] = side(p, t.swap.from), amt = big(t.swap.amt), out = K.swapOut(q[kin], q[kout], amt);
      if (out <= 0n || out < big(t.swap.min) || out >= 1n << BigInt(K.BITS)) { rejected.set(K.txhash(t), 'the price moved past your minimum, nothing was spent'); if (rejected.size > 500) rejected.delete(rejected.keys().next().value); t.dead = true; continue; }
      q[kin] += amt; q[kout] -= out; fills.set(t, out); }
    txs.push(t); }
  const fees = txs.reduce((a, t) => a + big(t.fee), 0n);
  // the first block pays 64 small outputs across the node's wallets so the first rings of 16 have members to hide among.
  // the block that opens the DEX does the same for each new asset, so a ring of 16 exists for it from the first swap.
  const pay = first ? Array.from({ length: 64 }, (_, i) => [W[i % W.length].address, ISSUE, 0]) : [[W[0].address, ISSUE + fees, 0]];
  if (open) for (const a of Object.keys(DEX_GRANT).map(Number)) for (let i = 0; i < 48; i++) pay.push([W[1 + i % (W.length - 1)].address, DEX_GRANT[a], a]);
  const cb = { v: 1, coinbase: true, height: h, R: K.ph(K.G.multiply(r)), vout: pay.map(([a, v, as], i) => ({ ...K.makeOutput(a, v, i, r, true).o, ...(as ? { a: as } : {}) })) };
  const ids = [K.txhash(cb), ...txs.map((t) => K.txhash(t))], before = S.acc, leaves = { outs: [], kis: [] }, ts = now();
  S.txs[ids[0]] = { ...cb, h, ts }; addOutputs(ids[0], cb, h, true, leaves);
  txs.forEach((t, k) => { const id = ids[k + 1]; S.txs[id] = { ...t, h, ts }; t.vin.forEach((v) => { S.kis[v.ki] = id; leaves.kis.push(v.ki); }); addOutputs(id, t, h, false, leaves);
    if (t.swap) { const p = S.dex.pools[t.swap.pool], [kin, kout, to] = side(p, t.swap.from), out = fills.get(t), amt = big(t.swap.amt);
      // the pool pays the trader: amount public (the pool had to price it), owner a one-time key nobody can link to an address
      addOutput({ P: t.swap.P, C: K.ph(K.commit(1n, out)), amt: String(out), ...(to ? { a: to } : {}) }, t.R, t.vout.length, h, id, true, leaves);
      p[kin] = String(big(p[kin]) + amt); p[kout] = String(big(p[kout]) - out); p.swaps++; p.vol = String(big(p.vol) + (t.swap.from === p.a ? amt : out)); S.dex.swaps++; S.txs[id].filled = String(out);
      S.dex.trades.unshift({ id, h, ts, pool: p.id, from: t.swap.from, to, in: t.swap.amt, out: String(out) }); if (S.dex.trades.length > 60) S.dex.trades.length = 60; } });
  S.acc = apply(before, leaves.outs, leaves.kis);
  const b = { height: h, prev: first ? '0'.repeat(64) : tip().hash, ts, root: K.txhash(ids), state: stateRoot(S.acc) };
  b.hash = K.txhash(header(b)); b.txs = ids; b.size = JSON.stringify(txs).length + 400; b.fees = String(fees); b.outs = leaves.outs.length; b.kis = leaves.kis.length;
  S.issued = String(big(S.issued) + pay.reduce((a, [, v, as]) => a + (as ? 0n : v), 0n) - fees); S.blocks.push(b); mempool = mempool.filter((t) => !t.dead && !t.vin.some((v) => S.kis[v.ki])); prune();
  settle.onBlock(b, leaves, before); save();
  if (txs.length || first || open) console.log(`block ${h} · ${txs.length} private tx · ${fills.size} swaps · outputs ${S.outs.length}${open ? ' · DEX open' : ''}`);
}
function tick() { try { if (!S.blocks.length || mempool.length || now() - tip().ts >= HEARTBEAT_SEC * 1000) produce(); } catch (e) { console.error('block failed:', e); } }
// keep full signatures/proofs for recent blocks; older txs keep what wallets and explorers need
function prune() { const cut = S.blocks.length - 1 - 3000; if (cut <= 0) return; for (const id of S.blocks[cut].txs || []) { const t = S.txs[id]; if (t && t.vin && !t.pruned) { t.vin.forEach((v) => { delete v.sig; }); t.vout.forEach((o) => delete o.rp); t.pruned = true; } } }

// ---------- activity: the node's other wallets pay each other with real private transactions ----------
async function bots() {
  for (;;) { await new Promise((r) => setTimeout(r, BOT_MS + Math.random() * BOT_MS * 1.3));
    try { const from = 1 + Math.floor(Math.random() * (W.length - 1)), cands = W.filter((_, k) => k !== from), to = cands[Math.floor(Math.random() * cands.length)];
      if (balance(from) < 5n * K.UNIT) { await submit(await walletSend(0, W[from].address, 400n * K.UNIT)); continue; }
      if (S.dex && Math.random() < 0.6) {                                // a real private swap, sized to the pool, leaning back toward where the pool started
        const p = S.dex.pools[Math.floor(Math.random() * S.dex.pools.length)], seed = POOL_SEED[p.id], rich = big(p.ra) * seed.rb > seed.ra * big(p.rb);   // more TACIT in the pool than at the start
        let sellA = Math.random() < (rich ? 0.3 : 0.7); const amtOf = (sa) => { const rin = big(sa ? p.ra : p.rb), cap = balance(from, sa ? p.a : p.b) - (sa ? MIN_FEE * 2n : 0n), want = rin * BigInt(5 + Math.floor(Math.random() * 40)) / 100000n; return want < cap ? want : cap; };
        let amt = amtOf(sellA); if (amt < 1000n) { sellA = !sellA; amt = amtOf(sellA); } if (amt < 1000n) continue;
        const fromA = sellA ? p.a : p.b, out = K.swapOut(sellA ? p.ra : p.rb, sellA ? p.rb : p.ra, amt);
        await submit(await walletSend(from, null, amt, fromA, { pool: p.id, min: out * 97n / 100n })); continue; }
      const amt = BigInt(Math.floor((0.5 + Math.random() * 20) * 1e6)); await submit(await walletSend(from, to.address, amt)); } catch (e) { /* not enough mature coins yet */ } }
}
async function submit(tx) { if (mempool.length > 200) throw 'mempool full'; if (!tx || !Array.isArray(tx.vin) || !Array.isArray(tx.vout)) throw 'malformed';
  const ring = {}; for (const v of tx.vin) for (const g of Array.isArray(v.ring) ? v.ring.slice(0, 16) : []) { const o = getOut(g); if (o) ring[g] = o; }
  const kis = tx.vin.map((v) => v && v.ki).filter((k) => typeof k === 'string');
  if ([...tx.vin, ...tx.vout].some((x) => x && x.a !== undefined && !ASSETS[x.a])) throw 'unknown asset';
  if (tx.swap) { const p = S.dex && S.dex.pools[tx.swap.pool]; if (!p || (tx.swap.from !== p.a && tx.swap.from !== p.b)) throw 'no such pool for that asset'; }
  const err = await work('verify', tx, ring, kis.filter(spent)); if (err) throw err; if (kis.some(spent)) throw 'key image already spent'; if (big(tx.fee) < MIN_FEE) throw 'fee below 0.01 TACIT'; mempool.push(tx); return K.txhash(tx); }

// ---------- views ----------
const txSummary = (id) => { const t = S.txs[id]; if (!t) return null; return { id, h: t.h, ts: t.ts, coinbase: !!t.coinbase, ins: t.vin ? t.vin.length : 0, outs: t.vout.length + (t.swap ? 1 : 0), fee: t.fee || '0', amount: t.coinbase ? t.vout.reduce((a, o) => a + (o.a ? 0n : big(o.amt)), 0n).toString() : null, swap: t.swap ? swapView(t) : null }; };
const swapView = (t) => { const p = S.dex.pools[t.swap.pool], to = t.swap.from === p.a ? p.b : p.a; return { pool: p.id, from: t.swap.from, to, fromSym: sym(t.swap.from), toSym: sym(to), amt: t.swap.amt, min: t.swap.min, out: t.filled || null }; };
const dexView = () => ({ assets: ASSETS, feeBps: Number(K.SWAP_FEE_BPS), open: !!S.dex, since: S.dex?.since || null, swaps: S.dex?.swaps || 0, pools: (S.dex?.pools || []).map((p) => ({ ...p, pair: sym(p.a) + '/' + sym(p.b) })), trades: (S.dex?.trades || []).slice(0, 40), pending: mempool.filter((t) => t.swap).length });
const blockView = (b) => ({ height: b.height, hash: b.hash, prev: b.prev, ts: b.ts, root: b.root, state: b.state, size: b.size, fees: b.fees, txs: b.txs.length, private: b.txs.length - 1, outs: b.outs, kis: b.kis, batch: settle.of(b.height) });
function stats() { const last = S.blocks.slice(-20), span = last.length > 1 ? (last[last.length - 1].ts - last[0].ts) / (last.length - 1) / 1000 : HEARTBEAT_SEC, v = settle.view(1);
  return { name: 'TACIT', ticker: 'TACIT', network: 'testnet', layer: 3, settlesTo: 'Elysium', era: S.era, height: height(), outputs: S.outs.length, keyImages: S.acc.nKi, privateTxs: S.acc.nKi ? Object.values(S.txs).filter((t) => !t.coinbase).length : 0, mempool: mempool.length,
    issued: S.issued, blockTime: +span.toFixed(1), heartbeat: HEARTBEAT_SEC, ring: K.RING, bits: K.BITS, maturity: MATURITY, ca: TACIT_CA || null, faucet: String(FAUCET), fee: String(MIN_FEE), stateRoot: stateRoot(S.acc), dex: { open: !!S.dex, swaps: S.dex?.swaps || 0, pools: S.dex?.pools.length || 0 },
    settlement: { deployed: v.deployed, posting: v.posting, contract: v.contract, posted: v.posted, sealed: v.sealed, settledHeight: v.settledHeight, lastPostedAt: v.lastPostedAt, batchBlocks: v.batchBlocks, open: v.open } }; }
function search(q) { q = String(q || '').trim(); if (/^\d+$/.test(q) && blk(+q)) return { type: 'block', id: q };
  if (/^[0-9a-f]{64}$/.test(q)) { if (S.txs[q]) return { type: 'tx', id: q }; const b = S.blocks.find((x) => x.hash === q); if (b) return { type: 'block', id: String(b.height) }; if (S.kis[q]) return { type: 'tx', id: S.kis[q] }; }
  return null; }

// ---------- http ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json', '.mp4': 'video/mp4' };
const PAGES = { '/': 'index.html', '/dex': 'dex.html', '/explorer': 'explorer.html', '/wallet': 'wallet.html', '/docs': 'docs.html', '/settlement': 'settlement.html' };
const json = (res, code, o) => { res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); };
const body = (req) => new Promise((ok) => { let d = ''; req.on('data', (c) => { d += c; if (d.length > 3e6) req.destroy(); }); req.on('end', () => { try { ok(JSON.parse(d || '{}')); } catch { ok({}); } }); });
const hits = new Map(); const limited = (ip, key, per) => { const k = ip + key, t = hits.get(k) || 0; if (now() - t < per) return true; hits.set(k, now()); return false; };
let started = false;

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'), p = u.pathname, ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0];
  try {
    if (p === '/healthz') return json(res, 200, { ok: true, started });
    if (p.startsWith('/api/') && !started) return json(res, 503, { error: 'the node is starting' });
    if (p === '/api/stats') return json(res, 200, stats());
    if (p === '/api/config') return json(res, 200, { site: SITE, ca: TACIT_CA || null, x: process.env.X_URL || 'https://x.com/TacitL3', github: process.env.GITHUB_URL || 'https://github.com/TacitL3/tacit' });
    if (p === '/api/blocks') { const lim = Math.min(100, +u.searchParams.get('limit') || 15); return json(res, 200, S.blocks.slice(-lim).reverse().map(blockView)); }
    if (p.startsWith('/api/block/')) { const id = decodeURIComponent(p.slice(11)), b = /^\d+$/.test(id) ? blk(+id) : S.blocks.find((x) => x.hash === id); if (!b) return json(res, 404, { error: 'no such block' }); return json(res, 200, { ...blockView(b), tx: b.txs.map(txSummary).filter(Boolean) }); }
    if (p === '/api/txs') { const ids = []; for (let i = S.blocks.length - 1; i >= 0 && ids.length < 20; i--) for (const id of [...S.blocks[i].txs].reverse()) if (!S.txs[id]?.coinbase && ids.length < 20) ids.push(id); return json(res, 200, { mempool: mempool.map((t) => ({ id: K.txhash(t), ins: t.vin.length, outs: t.vout.length, fee: t.fee })), recent: ids.map(txSummary) }); }
    // full transaction + its ring members, so anyone can re-run verifyTx themselves (the explorer does it in the browser)
    if (p.startsWith('/api/rawtx/')) { const id = p.slice(11), t = S.txs[id] || mempool.find((x) => K.txhash(x) === id); if (!t) return json(res, 404, { error: 'no such transaction' }); if (t.coinbase) return json(res, 200, { coinbase: true });
      if (t.pruned) return json(res, 200, { pruned: true }); const ring = {}; for (const v of t.vin) for (const g of v.ring) ring[g] = getOut(g); const { h, ts, ...tx } = t; return json(res, 200, { tx, ring }); }
    if (p === '/api/dex') return json(res, 200, dexView());
    if (p.startsWith('/api/tx/')) { const id = p.slice(8), t = S.txs[id] || mempool.find((x) => K.txhash(x) === id); if (!t) return json(res, 404, { error: rejected.get(id) || 'no such transaction', rejected: rejected.has(id) });
      const ring = t.vin ? t.vin.map((v) => ({ ki: v.ki, pseudo: v.pseudo, asset: sym(v.a || 0), ring: v.ring, sig: v.sig ? { c0: v.sig.c0, r: v.sig.r.length } : null })) : [];
      return json(res, 200, { id, h: t.h ?? null, ts: t.ts ?? null, confirmations: t.h != null ? height() - t.h + 1 : 0, batch: t.h != null ? settle.of(t.h) : null, coinbase: !!t.coinbase, fee: t.fee || '0', R: t.R, vin: ring, swap: t.swap ? swapView(t) : null,
        vout: [...t.vout.map((o) => ({ P: o.P, C: o.C, asset: sym(o.a || 0), amount: t.coinbase ? o.amt : null, rangeBits: o.rp ? o.rp.length : t.coinbase ? 0 : K.BITS })), ...(t.swap && t.filled ? [{ P: t.swap.P, C: K.ph(K.commit(1n, big(t.filled))), asset: swapView(t).toSym, amount: t.filled, rangeBits: 0, fromPool: true }] : [])], size: JSON.stringify(t).length }); }
    if (p === '/api/search') { const r = search(u.searchParams.get('q')); return json(res, r ? 200 : 404, r || { error: 'nothing found: try a block height, block hash, tx id or key image' }); }
    // wallet sync
    if (p === '/api/outputs') { const from = Math.max(0, +u.searchParams.get('from') || 0), lim = Math.min(4000, +u.searchParams.get('limit') || 2000); return json(res, 200, { era: S.era, height: height(), total: S.outs.length, outs: S.outs.slice(from, from + lim).map((o, k) => ({ g: from + k, ...o })) }); }
    if (p === '/api/spent' && req.method === 'POST') { const d = await body(req); return json(res, 200, { spent: (d.kis || []).slice(0, 5000).map((k) => (S.kis[k] ? 'chain' : mempool.some((t) => t.vin.some((v) => v.ki === k)) ? 'pool' : null)) }); }
    if (p === '/api/decoys') { const avoid = (u.searchParams.get('avoid') || '').split(',').filter(Boolean).map(Number), n = Math.min(15 * 8, +u.searchParams.get('n') || 15), as = +u.searchParams.get('asset') || 0; try { return json(res, 200, { decoys: decoys(avoid, n, as), height: height() }); } catch (e) { return json(res, 200, { error: String(e) }); } }
    if (p === '/api/tx' && req.method === 'POST') { const d = await body(req); try { return json(res, 200, { ok: true, id: await submit(d.tx) }); } catch (e) { return json(res, 200, { error: String(e) }); } }
    if (p === '/api/faucet' && req.method === 'POST') { const d = await body(req); try { K.parseAddress(d.address); } catch (e) { return json(res, 200, { error: String(e) }); }
      const key = d.address.slice(0, 80); if (limited(ip, 'f', 30 * 60_000) || (S.faucet[key] && now() - S.faucet[key] < 60 * 60_000)) return json(res, 200, { error: 'one faucet drip per hour' });
      try { const id = await submit(await walletSend(0, d.address, FAUCET)); S.faucet[key] = now(); save(); return json(res, 200, { ok: true, id, amount: String(FAUCET) }); } catch (e) { hits.delete(ip + 'f'); return json(res, 200, { error: String(e) }); } }
    // settlement
    if (p === '/api/settlement') return json(res, 200, settle.view(Math.min(200, +u.searchParams.get('n') || 30)));
    if (p.startsWith('/api/settlement/batch/')) { const b = settle.batch(p.slice(22)); return json(res, b ? 200 : 404, b || { error: 'no such batch' }); }
    // static
    if (p.startsWith('/vendor/')) { const f = path.join(ROOT, 'node_modules', '@noble', path.normalize(p.slice(8)).replace(/^(\.\.[\\/])+/, '')); if (!f.startsWith(path.join(ROOT, 'node_modules')) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'public, max-age=86400' }); return fs.createReadStream(f).pipe(res); }
    const file = PAGES[p.replace(/\/$/, '') || '/'] || path.normalize(p).replace(/^(\.\.[\\/])+/, '').slice(1), full = path.join(CLIENT, file);
    if (!full.startsWith(CLIENT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' }); return res.end(fs.readFileSync(path.join(CLIENT, '404.html'))); }
    res.writeHead(200, { 'content-type': MIME[path.extname(full)] || 'application/octet-stream', 'cache-control': 'no-cache' }); fs.createReadStream(full).pipe(res);
  } catch (e) { json(res, 500, { error: String(e) }); }
}).listen(PORT, () => { console.log(`TACIT on :${PORT}`); });

// Start: ask Elysium what is already settled, rebuild the node's wallet views, then make blocks.
const ahead = await settle.boot(S.blocks.length ? height() : 0);
if (ahead != null) { const era = S.era + 1; Object.assign(S, fresh(), { base: ahead + 1, era }); owned = W.map(() => []); console.log(`state was behind Elysium · new era ${era} starting at height ${S.base}`); save(); }
let rescan = 0;
(function step() { const end = Math.min(rescan + 200, S.outs.length); for (; rescan < end; rescan++) scanOut(rescan);
  if (rescan < S.outs.length) return setImmediate(step);
  started = true; console.log(`height ${S.blocks.length ? height() : 'none yet'} · outputs ${S.outs.length} · batches sealed ${S.settle.next}`); tick(); setInterval(tick, TICK_SEC * 1000); bots(); })();
