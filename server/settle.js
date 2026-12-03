// TACIT settlement: seals batches of layer 3 blocks and posts one commitment per batch to TacitSettlement on Elysium.
// The contract receives two 32-byte roots per batch and nothing else: no address, no amount, no transaction.
//
// Reading the contract needs nothing but JSON-RPC. Posting needs SETTLE_KEY (the sequencer's key) and loads viem only then.
// Without a contract or key the node still seals batches and reports them as sealed, never as posted.
import { merkleRoot, stateRoot, apply, genesisAcc } from '../client/roots.js';

export const SEL = { postBatch: '0x0d21f55b', batchCount: '0x06f13056', lastHeight: '0x25159aa9', batch: '0x0eaa75fe', sequencer: '0x5c1bba38', chainId: '0x9a8a0592' };
const ABI = [{ type: 'function', name: 'postBatch', stateMutability: 'nonpayable', inputs: [{ name: 'index', type: 'uint256' }, { name: 'fromHeight', type: 'uint64' }, { name: 'toHeight', type: 'uint64' }, { name: 'blocksRoot', type: 'bytes32' }, { name: 'stateRoot', type: 'bytes32' }], outputs: [] }];

export function createSettlement(S, opt = {}) {
  const cfg = {
    batchBlocks: Math.max(1, +opt.batchBlocks || 20), rpc: opt.rpc || '', contract: /^0x[0-9a-fA-F]{40}$/.test(opt.contract || '') ? opt.contract : '', key: /^0x[0-9a-fA-F]{64}$/.test(opt.key || '') ? opt.key : '',
    chainId: +opt.chainId || 99901, explorer: opt.explorer || '', keepBatches: 400, keepDetail: 60, log: opt.log || console.log, dirty: opt.dirty || (() => {}),
  };
  S.settle = S.settle || { next: 0, lastSealed: 0, open: null, batches: [] };
  const st = S.settle; let ready = false, busy = false, lastError = '', sequencer = '', wallet = null, pub = null, onchain = { count: null, lastHeight: null, at: 0 };

  const rpc = async (method, params) => { const r = await fetch(cfg.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(12000) }); const j = await r.json(); if (j.error) throw new Error(j.error.message || 'rpc error'); return j.result; };
  const call = (data) => rpc('eth_call', [{ to: cfg.contract, data }, 'latest']);
  const word = (n) => BigInt(n).toString(16).padStart(64, '0');
  async function readChain() { const c = await call(SEL.batchCount), h = await call(SEL.lastHeight); onchain = { count: Number(BigInt(c)), lastHeight: Number(BigInt(h)), at: Date.now() }; return onchain; }
  async function readBatch(i) { const r = (await call(SEL.batch + word(i))).slice(2), w = (k) => r.slice(k * 64, k * 64 + 64); return { fromHeight: Number(BigInt('0x' + w(0))), toHeight: Number(BigInt('0x' + w(1))), postedAt: Number(BigInt('0x' + w(2))) * 1000, blocksRoot: w(3), stateRoot: w(4), chainHash: w(5) }; }

  // Called once, before the first block. Returns the height the contract has settled if it is ahead of this node
  // (the node lost its state): the caller must then start a fresh chain above that height, so nothing already
  // settled is ever posted again under a different root.
  async function boot(nodeHeight) {
    let ahead = null;
    if (!cfg.contract || !cfg.rpc) { ready = true; return ahead; }
    try {
      const code = await rpc('eth_getCode', [cfg.contract, 'latest']); if (!code || code === '0x') throw new Error('no contract at ' + cfg.contract);
      sequencer = '0x' + (await call(SEL.sequencer)).slice(26); const c = await readChain();
      if (c.lastHeight > nodeHeight) { cfg.log('settlement: contract is at height', c.lastHeight, 'and this node at', nodeHeight, '· starting above the settled height'); ahead = c.lastHeight; st.open = null; st.lastSealed = c.lastHeight; }
      if (c.count > st.next) st.next = c.count;
      for (const b of st.batches) if (b.status === 'sealed' && b.index < c.count) { const o = await readBatch(b.index); if (o.blocksRoot === b.blocksRoot && o.stateRoot === b.stateRoot) { b.status = 'posted'; b.postedAt = o.postedAt; } else b.status = 'superseded'; }
      if (cfg.key) { const { createWalletClient, createPublicClient, http, defineChain } = await import('viem'), { privateKeyToAccount } = await import('viem/accounts');
        const chain = defineChain({ id: cfg.chainId, name: 'Elysium', nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 }, rpcUrls: { default: { http: [cfg.rpc] } } }), account = privateKeyToAccount(cfg.key);
        if (account.address.toLowerCase() !== sequencer.toLowerCase()) throw new Error('SETTLE_KEY is ' + account.address + ' but the contract sequencer is ' + sequencer);
        wallet = createWalletClient({ account, chain, transport: http(cfg.rpc) }); pub = createPublicClient({ chain, transport: http(cfg.rpc) }); }
      cfg.log('settlement: contract', cfg.contract, '· batches on chain', c.count, '· last height', c.lastHeight, wallet ? '· posting on' : '· read only'); cfg.dirty();
    } catch (e) { lastError = String(e.message || e); cfg.log('settlement: not started ·', lastError); }
    ready = true; return ahead;
  }

  // Called for every block, in order, in the same tick that applied it. `leaves` are the outputs and key images the
  // block added; `before` is the accumulator just before the block, so a batch can be replayed from its first block.
  function onBlock(block, leaves, before) {
    if (block.height <= st.lastSealed) return;
    if (!st.open) st.open = { hashes: [], outs: [], kis: [], prev: before, fresh: before.nOut === 0 };
    const o = st.open; o.hashes.push(block.hash); o.outs.push(...leaves.outs); o.kis.push(...leaves.kis);
    if (!ready || o.hashes.length < cfg.batchBlocks) return;
    const after = apply(o.prev, o.outs, o.kis), from = block.height - o.hashes.length + 1;
    const b = { index: st.next++, from, to: block.height, blocksRoot: merkleRoot(o.hashes), stateRoot: stateRoot(after), outputs: after.nOut, keyImages: after.nKi, added: { outs: o.outs.length, kis: o.kis.length },
      hashes: o.hashes, outs: o.outs, kis: o.kis, prev: o.prev, fresh: o.fresh, sealedAt: Date.now(), status: 'sealed', tx: null, l2Block: null, postedAt: null };
    st.batches.push(b); st.open = null; st.lastSealed = block.height;
    if (st.batches.length > cfg.keepBatches) st.batches.splice(0, st.batches.length - cfg.keepBatches);
    for (const x of st.batches.slice(0, -cfg.keepDetail)) { delete x.hashes; delete x.outs; delete x.kis; }
    cfg.dirty(); post();
  }

  // Posts sealed batches in order, one transaction at a time. A batch is only marked posted after its receipt succeeds.
  async function post() {
    if (busy || !wallet) return; busy = true;
    try {
      for (;;) {
        const c = await readChain(), b = st.batches.find((x) => x.status === 'sealed'); if (!b) break;
        if (b.index < c.count) { const o = await readBatch(b.index); b.status = o.blocksRoot === b.blocksRoot && o.stateRoot === b.stateRoot ? 'posted' : 'superseded'; b.postedAt = o.postedAt; cfg.dirty(); continue; }
        if (b.index > c.count) { lastError = `batch ${b.index} is sealed but the contract expects ${c.count}`; break; }
        const hash = await wallet.writeContract({ address: cfg.contract, abi: ABI, functionName: 'postBatch', args: [BigInt(b.index), BigInt(b.from), BigInt(b.to), '0x' + b.blocksRoot, '0x' + b.stateRoot] });
        const rc = await pub.waitForTransactionReceipt({ hash, timeout: 120000 }); if (rc.status !== 'success') throw new Error('postBatch reverted in ' + hash);
        b.status = 'posted'; b.tx = hash; b.l2Block = Number(rc.blockNumber); b.postedAt = Date.now(); lastError = ''; cfg.dirty(); cfg.log('settlement: batch', b.index, 'blocks', b.from + '-' + b.to, 'posted in', hash);
      }
    } catch (e) { lastError = String(e.shortMessage || e.message || e).slice(0, 200); cfg.log('settlement: post failed ·', lastError); }
    busy = false;
  }
  const timer = setInterval(() => { if (ready) post(); }, 30000); timer.unref();

  const slim = (b) => ({ index: b.index, from: b.from, to: b.to, blocks: b.to - b.from + 1, blocksRoot: b.blocksRoot, stateRoot: b.stateRoot, outputs: b.outputs, keyImages: b.keyImages, added: b.added, sealedAt: b.sealedAt, status: b.status, tx: b.tx, l2Block: b.l2Block, postedAt: b.postedAt });
  function view(n = 30) {
    const posted = st.batches.filter((b) => b.status === 'posted'), last = posted[posted.length - 1];
    return { l2: { name: 'Elysium', chainId: cfg.chainId, rpc: cfg.rpc, explorer: cfg.explorer }, contract: cfg.contract, sequencer, batchBlocks: cfg.batchBlocks, deployed: !!cfg.contract && !!sequencer, posting: !!wallet, error: lastError,
      onchain: onchain.count == null ? null : onchain, sealed: st.next, posted: posted.length, settledHeight: last ? last.to : (onchain.lastHeight || 0), lastPostedAt: last ? last.postedAt : null,
      open: { from: st.lastSealed + 1, blocks: st.open ? st.open.hashes.length : 0, of: cfg.batchBlocks }, batches: st.batches.slice(-n).reverse().map(slim) };
  }
  const batch = (i) => { const b = st.batches.find((x) => x.index === +i); return b ? { ...slim(b), hashes: b.hashes || null, outs: b.outs || null, kis: b.kis || null, prev: b.prev || null, fresh: !!b.fresh } : null; };
  const of = (h) => { const b = st.batches.find((x) => x.from <= h && h <= x.to); return b ? { index: b.index, status: b.status } : null; };
  return { boot, onBlock, post, view, batch, of, cfg };
}
export { genesisAcc };
