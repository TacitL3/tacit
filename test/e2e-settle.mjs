// End to end: a TACIT node settling to a local Elysium. Sends private payments the way the browser wallet does, then checks
// what lands in the contract against the node and replays it, then loses the node's state on purpose.   node test/e2e-settle.mjs
import assert from 'node:assert'; import path from 'node:path'; import os from 'node:os'; import fs from 'node:fs';
import { startElysium, startNode, rpcCall, sleep, SEQ, OTHER_KEY, CHAIN_HASH } from '../_dev/local.mjs';
import * as K from '../client/rct.js'; import { merkleRoot, stateRoot, apply, genesisAcc } from '../client/roots.js'; import { SEL } from '../server/settle.js';
const tmp = (n) => path.join(os.tmpdir(), `tacit-e2e-${process.pid}-${n}.json`), get = async (u) => (await fetch(u)).json(), post = async (u, d) => (await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(d) })).json();
const word = (n) => BigInt(n).toString(16).padStart(64, '0');
let pass = 0; const ok = (c, name) => { assert.ok(c, name); pass++; console.log('ok', pass, name); };
const until = async (f, ms, what) => { const end = Date.now() + ms; for (;;) { const v = await f().catch(() => null); if (v) return v; if (Date.now() > end) throw new Error('timed out waiting for ' + what); await sleep(600); } };

const el = await startElysium(8555); const call = (data) => rpcCall(el.url, 'eth_call', [{ to: el.contract, data }, 'latest']);
const onchain = async (i) => { const r = (await call(SEL.batch + word(i))).slice(2), w = (k) => r.slice(k * 64, k * 64 + 64); return { from: Number(BigInt('0x' + w(0))), to: Number(BigInt('0x' + w(1))), blocksRoot: w(3), stateRoot: w(4), chainHash: w(5) }; };
const count = async () => Number(BigInt(await call(SEL.batchCount)));
const env = { ELYSIUM_RPC: el.url, SETTLEMENT_ADDR: el.contract, SETTLE_KEY: SEQ.key, BATCH_BLOCKS: '3', HEARTBEAT_SEC: '2', TICK_SEC: '1', BOT_MS: '99999999' };
let node, node2, node3; const files = [tmp(1), tmp(2), tmp(3)];
async function sync(url, w) { const { outs } = await get(url + '/api/outputs?from=0&limit=4000'); const mine = [];
  for (const o of outs) { const r = K.scan(w, o, o.R, o.i); if (r) mine.push({ ...r, gidx: o.g, P: o.P, C: o.C, h: o.h, ki: K.keyImage(r.x, o.P) }); }
  const { spent } = await post(url + '/api/spent', { kis: mine.map((m) => m.ki) }); return mine.map((m, i) => ({ ...m, spent: spent[i] })); }
try {
  ok((await call(SEL.chainId)) === CHAIN_HASH, 'contract deployed with the chain id hash');
  node = startNode({ port: 8356, dataPath: files[0], env }); const U = node.url;
  const s0 = await until(async () => { const s = await get(U + '/api/stats'); return s.height >= 2 ? s : null; }, 30000, 'the first blocks');
  ok(s0.layer === 3 && s0.ring === 16 && s0.outputs >= 64, `node is up at height ${s0.height} with ${s0.outputs} outputs`);

  // private payments, built exactly as the browser wallet builds them
  const alice = K.wallet(), bob = K.wallet();
  ok((await post(U + '/api/faucet', { address: 'tct1nope' })).error, 'faucet rejects a bad address');
  const f = await post(U + '/api/faucet', { address: alice.address }); ok(f.ok, 'faucet pays alice in a private transaction ' + (f.error || ''));
  await until(async () => (await get(U + '/api/tx/' + f.id)).confirmations >= 1, 20000, 'the faucet transaction');
  const ft = await get(U + '/api/tx/' + f.id); ok(ft.vin[0].ring.length === 16 && ft.vout.every((o) => o.amount === null), 'in a block: ring of 16, no amount shown');
  let mine = await sync(U, alice); ok(mine.length === 1 && mine[0].v === 25_000_000n, 'alice finds 25 TACIT with her view key');
  await until(async () => (await get(U + '/api/stats')).height - mine[0].h >= 1, 20000, 'one confirmation');
  const u = mine[0], { decoys } = await get(U + '/api/decoys?avoid=' + u.gidx);
  const tx = K.buildTx([{ ...u, decoys }], [{ address: bob.address, v: 10_000_000n }, { address: alice.address, v: 14_990_000n }], 10_000n);
  const sent = await post(U + '/api/tx', { tx }); ok(sent.ok, 'alice pays bob: accepted ' + (sent.error || ''));
  ok((await post(U + '/api/tx', { tx })).error, 'the same transaction again is rejected as a double spend');
  const forged = JSON.parse(JSON.stringify(tx)); forged.vout[0].C = forged.vout[1].C; ok((await post(U + '/api/tx', { tx: forged })).error, 'a forged commitment is rejected');
  await until(async () => (await get(U + '/api/tx/' + sent.id)).confirmations >= 1, 20000, 'the payment');
  const bobs = await sync(U, bob); ok(bobs.length === 1 && bobs[0].v === 10_000_000n, 'bob finds 10 TACIT');
  mine = await sync(U, alice); ok(mine.find((m) => m.gidx === u.gidx).spent === 'chain' && mine.some((m) => m.v === 14_990_000n), 'alice sees the spend and her change');
  ok((await get(U + '/api/search?q=' + tx.vin[0].ki)).id === sent.id, 'search by key image finds the transaction');
  const payH = (await get(U + '/api/tx/' + sent.id)).h;

  // settlement
  const s1 = await until(async () => { const s = await get(U + '/api/settlement'); return s.posted >= 2 && s.settledHeight >= payH ? s : null; }, 90000, 'the payment to be settled');
  ok(s1.deployed && s1.posting && s1.sequencer.toLowerCase() === SEQ.address.toLowerCase(), 'node reports the contract and its sequencer');
  const posted = s1.batches.filter((b) => b.status === 'posted').sort((a, b) => a.index - b.index);
  ok(posted[0].index === 0 && posted[0].from === 1 && posted.every((b, i) => !i || b.from === posted[i - 1].to + 1), 'batches are contiguous from height 1');
  let prevRoot = null, sawSpend = false;
  for (const b of posted) {
    const c = await onchain(b.index), full = await get(U + '/api/settlement/batch/' + b.index);
    ok(c.from === b.from && c.to === b.to && c.blocksRoot === b.blocksRoot && c.stateRoot === b.stateRoot, `batch ${b.index}: Elysium holds what the node reports (blocks ${b.from}-${b.to})`);
    ok(full.hashes.length === b.to - b.from + 1 && merkleRoot(full.hashes) === c.blocksRoot, `batch ${b.index}: block hashes recompute to the root on Elysium`);
    ok(stateRoot(apply(full.prev, full.outs, full.kis)) === c.stateRoot, `batch ${b.index}: replaying ${full.outs.length} outputs and ${full.kis.length} key images gives the state root on Elysium`);
    ok(prevRoot == null ? stateRoot(full.prev) === stateRoot(genesisAcc()) : stateRoot(full.prev) === prevRoot, `batch ${b.index}: it starts from ${prevRoot == null ? 'the empty state' : 'the state root of the batch before it'}`);
    prevRoot = c.stateRoot; if (full.kis.includes(tx.vin[0].ki)) sawSpend = true;
  }
  ok(sawSpend, "alice's key image is inside a settled batch");
  const blk = await get(U + '/api/block/' + payH); ok(blk.batch && blk.batch.status === 'posted', 'the explorer shows the payment block as settled');
  const rc = await rpcCall(el.url, 'eth_getTransactionReceipt', [posted[0].tx]); ok(rc && rc.status === '0x1' && rc.to.toLowerCase() === el.contract.toLowerCase(), 'the posting transaction succeeded on Elysium');
  const raw = await rpcCall(el.url, 'eth_getTransactionByHash', [posted[0].tx]); ok(raw.input.length === 10 + 5 * 64, 'the posting carries five words: a batch number, two heights and two hashes');
  await node.stop();

  // the node comes back with its state gone: it must not reuse settled heights or batch numbers
  const before = await count(), lastH = Number(BigInt(await call(SEL.lastHeight)));
  node2 = startNode({ port: 8356, dataPath: files[1], env });
  const s2 = await until(async () => { const s = await get(node2.url + '/api/settlement'); return (await count()) > before && s.posted >= 1 ? s : null; }, 90000, 'a batch after the restart');
  const nb = s2.batches.filter((b) => b.status === 'posted').sort((a, b) => a.index - b.index)[0], c2 = await onchain(nb.index);
  ok(nb.index === before && nb.from === lastH + 1, `after losing its state the node resumed at batch ${before}, height ${lastH + 1}`);
  ok(c2.from === lastH + 1 && c2.blocksRoot === nb.blocksRoot, 'and the contract accepted it as the next batch');
  const st2 = await get(node2.url + '/api/stats'); ok(st2.height > lastH && st2.era === 1, 'heights continue above the settled height, in a new era');
  ok((await get(node2.url + '/api/settlement/batch/' + nb.index)).fresh, 'the first batch of the new era is marked as a fresh start');
  await node2.stop();

  // a key that is not the sequencer must never post, and the node must say why
  const frozen = await count(); node3 = startNode({ port: 8356, dataPath: files[2], env: { ...env, SETTLE_KEY: OTHER_KEY } });
  const s3 = await until(async () => { const s = await get(node3.url + '/api/settlement'); return s.sealed > frozen ? s : null; }, 90000, 'a sealed batch with the wrong key');
  ok(!s3.posting && /sequencer/.test(s3.error), 'wrong key: posting is off and the reason is reported');
  ok(s3.batches.every((b) => b.status !== 'posted' || b.index < frozen) && (await count()) === frozen, 'wrong key: nothing new reached the contract');
  console.log(pass + ' passed');
} catch (e) { console.error('FAILED', e.message); for (const n of [node, node2, node3]) if (n) console.error(n.log().slice(-800)); process.exitCode = 1; }
finally { for (const n of [node, node2, node3]) if (n) await n.stop(); el.stop(); for (const f of files) for (const x of ['', '.bak', '.tmp']) { try { fs.unlinkSync(f + x); } catch {} } }
