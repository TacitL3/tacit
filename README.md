# TACIT

A private layer 3 that settles to Elysium.

Every transaction hides its sender in a ring of sixteen, pays a one-time address and seals its amount. Blocks are grouped into batches, and each batch is written to a contract on Elysium as two hashes. Elysium never receives an address or an amount.

## What is in here

| Path | What it is |
| --- | --- |
| `client/rct.js` | The proofs: 16-member MLSAG ring signatures with key images, stealth one-time outputs, Pedersen commitments, 48-bit range proofs. Used by the browser wallet and by the sequencer. |
| `client/roots.js` | The two hashes a batch writes to Elysium, and how to recompute them. |
| `server/index.js` | The sequencer: verifies transactions, makes blocks, serves the API, wallet, explorer and site. |
| `server/settle.js` | Seals batches and posts them to the contract. |
| `contracts/src/TacitSettlement.sol` | The settlement contract. Holds no funds. |
| `test/` | Proof tests, root tests, and an end-to-end run against a local Elysium. |

## Run it

```
npm install
npm run dev              # local Elysium (anvil) + contract + node on http://localhost:8354
npm test                 # 17 proof checks, 10 root checks, 36 end-to-end checks
npm run test:contracts   # 10 forge tests
```

Needs Node 24 and Foundry.

## What settles

```
postBatch(index, fromHeight, toHeight, blocksRoot, stateRoot)
```

- `blocksRoot`: SHA3-256 Merkle root of the block hashes in the batch.
- `stateRoot`: SHA3-256 over two running hashes and their counts: one over every output ever created, one over every key image ever spent.

Batches must continue without a gap and each is chained to the one before. The settlement page rebuilds both hashes in the browser and compares them with what Elysium holds.

## Environment

| Variable | Meaning |
| --- | --- |
| `PORT`, `DATA_PATH` | Where to listen and where to keep the chain state. Put `DATA_PATH` on a persistent volume. |
| `ELYSIUM_RPC`, `SETTLEMENT_ADDR`, `SETTLE_KEY` | The contract to post to and the sequencer's key. Without them the node seals batches and reports them as sealed, never as posted. |
| `BATCH_BLOCKS`, `HEARTBEAT_SEC` | Blocks per batch (20) and the longest gap between blocks (30 s). |
| `TACIT_CA`, `X_URL`, `GITHUB_URL`, `SITE_URL` | Shown on the site when set. |

## Limits

One sequencer. Elysium records batches and does not verify what is inside them; anyone can, from public data. There is no bridge, so nothing is held for anyone. The coin on this network comes from the faucet.

MIT.
