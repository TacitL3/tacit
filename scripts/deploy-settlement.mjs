// Deploys TacitSettlement to Elysium.
//
//   DEPLOYER_KEY=0x... SEQUENCER=0x...  node scripts/deploy-settlement.mjs          dry run: prints the plan, sends nothing
//   DEPLOYER_KEY=0x... SEQUENCER=0x...  node scripts/deploy-settlement.mjs --yes    sends the deployment
//
// SEQUENCER is the address whose key the node will post batches with (SETTLE_KEY). The contract holds no funds.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'; import { execFileSync } from 'node:child_process'; import path from 'node:path'; import os from 'node:os';
import { createWalletClient, createPublicClient, http, defineChain, keccak256, toHex, getContractAddress, formatEther, isAddress } from 'viem'; import { privateKeyToAccount } from 'viem/accounts';
const RPC = process.env.RPC_URL || 'https://rpc.elysium.kinetiq.xyz', CHAIN_ID = +(process.env.CHAIN_ID || 99901), go = process.argv.includes('--yes'), L3 = 'tacit-l3-1';
const die = (m) => { console.error('deploy-settlement: ' + m); process.exit(1); };
if (!/^0x[0-9a-fA-F]{64}$/.test(process.env.DEPLOYER_KEY || '')) die('set DEPLOYER_KEY in your shell (it is not saved anywhere)');
if (!isAddress(process.env.SEQUENCER || '')) die('set SEQUENCER to the address that will post batches');
const root = new URL('..', import.meta.url), forge = path.join(os.homedir(), '.foundry', 'bin', 'forge' + (process.platform === 'win32' ? '.exe' : ''));
execFileSync(forge, ['build', '--silent'], { cwd: new URL('contracts', root) });
const art = JSON.parse(readFileSync(new URL('contracts/out/TacitSettlement.sol/TacitSettlement.json', root), 'utf8'));
const chain = defineChain({ id: CHAIN_ID, name: 'Elysium', nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
const account = privateKeyToAccount(process.env.DEPLOYER_KEY), pub = createPublicClient({ chain, transport: http(RPC) }), wallet = createWalletClient({ account, chain, transport: http(RPC) });
if ((await pub.getChainId()) !== CHAIN_ID) die('the RPC is not chain ' + CHAIN_ID);
const bal = await pub.getBalance({ address: account.address }), nonce = await pub.getTransactionCount({ address: account.address }), at = getContractAddress({ from: account.address, nonce: BigInt(nonce) }), id = keccak256(toHex(L3));
console.log(`chain       ${CHAIN_ID}\ndeployer    ${account.address} (${formatEther(bal)} HYPE)\nsequencer   ${process.env.SEQUENCER}\nlayer 3 id  keccak256("${L3}") = ${id}\n\nwill deploy\n  TacitSettlement ${at}`);
if (!go) { console.log('\nDry run. Nothing was sent. Re-run with --yes to deploy.'); process.exit(0); }
if (bal < 5n * 10n ** 15n) die('the deployer needs at least 0.005 HYPE for gas');
const hash = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode.object, args: [process.env.SEQUENCER, id] }), rc = await pub.waitForTransactionReceipt({ hash, timeout: 180000 });
if (rc.status !== 'success') die('the deployment reverted in ' + hash);
mkdirSync(new URL('deployments', root), { recursive: true });
writeFileSync(new URL(`deployments/${CHAIN_ID}.json`, root), JSON.stringify({ settlement: rc.contractAddress, sequencer: process.env.SEQUENCER, chainId: id, tx: hash, deployedAt: new Date().toISOString() }, null, 2) + '\n');
console.log(`deployed    ${rc.contractAddress}\n\nSaved to deployments/${CHAIN_ID}.json. Set SETTLEMENT_ADDR to it on the node, and SETTLE_KEY to the sequencer's key.`);
