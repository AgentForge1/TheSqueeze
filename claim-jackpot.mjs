import { createPublicClient, createWalletClient, http, parseAbi, formatEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const CHAIN_ID = 99901;
const RPC_URL = 'https://rpc.montramarkets.xyz';

const LAUNCH_HOOK    = '0x6b1216A40B65c83e9c9e18a562C446697B8cf8EC';
const LAUNCH_LENS    = '0xb4c202910C40C3A83F6C55683460790AaEc487d4';
const SPLITTER       = process.env.SPLITTER_ADDRESS;
const POOL_ID        = process.env.POOL_ID;
const JACKPOT_WALLET = process.env.JACKPOT_WALLET;

if (!process.env.CLAIM_BOT_KEY) throw new Error('CLAIM_BOT_KEY is missing');
if (!SPLITTER)       throw new Error('SPLITTER_ADDRESS is missing');
if (!POOL_ID)        throw new Error('POOL_ID is missing');
if (!JACKPOT_WALLET) throw new Error('JACKPOT_WALLET is missing');

const hookAbi = parseAbi([
  'function sweep(bytes32 poolId) returns (uint256 creatorAmount, uint256 protocolAmount)',
  'function pendingCreator(bytes32 poolId) view returns (uint256)',
  'function tab(bytes32 poolId) view returns (uint256)',
]);

const splitterAbi = parseAbi([
  'function distribute() returns (uint256 amount)',
  'function collect(address to, uint256 amount) returns (uint256)',
  'function owed(address) view returns (uint256)',
]);

const lensAbi = parseAbi([
  'function creatorClaimable(address hook, bytes32 poolId) view returns (uint256)',
]);

const client = createPublicClient({ transport: http(RPC_URL) });
const account = privateKeyToAccount(process.env.CLAIM_BOT_KEY);
const wallet = createWalletClient({
  account,
  transport: http(RPC_URL),
  chain: {
    id: CHAIN_ID,
    name: 'Elysium',
    nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 },
    rpcUrls: { default: { http: [RPC_URL] } },
  },
});

async function waitForSuccess(hash, label) {
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') {
    throw new Error(`${label} failed (tx ${hash}, status ${receipt.status})`);
  }
  console.log(`${label} confirmed:`, hash);
  return receipt;
}

async function readTab() {
  return client.readContract({
    address: LAUNCH_HOOK,
    abi: hookAbi,
    functionName: 'tab',
    args: [POOL_ID],
  });
}

async function main() {
  const pending = await client.readContract({
    address: LAUNCH_HOOK, abi: hookAbi, functionName: 'pendingCreator', args: [POOL_ID],
  });
  let tab = await readTab();

  const owedJackpot = await client.readContract({
    address: SPLITTER, abi: splitterAbi, functionName: 'owed', args: [JACKPOT_WALLET],
  });
  const creatorClaimable = await client.readContract({
    address: LAUNCH_LENS, abi: lensAbi, functionName: 'creatorClaimable', args: [LAUNCH_HOOK, POOL_ID],
  });
  const walletBal = await client.getBalance({ address: JACKPOT_WALLET });

  const jackpotTotal = walletBal + owedJackpot + (creatorClaimable * 80n / 100n);

  console.log('pendingCreator:', formatEther(pending), 'HYPE');
  console.log('tab:',            formatEther(tab), 'HYPE');
  console.log('owed(jackpot):',  formatEther(owedJackpot), 'HYPE');
  console.log('creatorClaimable:', formatEther(creatorClaimable), 'HYPE');
  console.log('wallet balance:', formatEther(walletBal), 'HYPE');
  console.log('jackpot total:',  formatEther(jackpotTotal), 'HYPE');

  if (pending > 0n) {
    const hash = await wallet.writeContract({
      address: LAUNCH_HOOK, abi: hookAbi, functionName: 'sweep', args: [POOL_ID],
    });
    console.log('sweep tx:', hash);
    await waitForSuccess(hash, 'sweep');

    // Re-read tab AFTER sweep confirms (fixes sequencing bug)
    tab = await readTab();
    console.log('tab after sweep:', formatEther(tab), 'HYPE');
  }

  if (tab > 0n) {
    const hash = await wallet.writeContract({
      address: SPLITTER, abi: splitterAbi, functionName: 'distribute',
    });
    console.log('distribute tx:', hash);
    await waitForSuccess(hash, 'distribute');
  } else {
    console.log('tab is 0 — nothing to distribute');
  }

  const owedNow = await client.readContract({
    address: SPLITTER, abi: splitterAbi, functionName: 'owed', args: [JACKPOT_WALLET],
  });
  if (owedNow > 0n) {
    const hash = await wallet.writeContract({
      address: SPLITTER, abi: splitterAbi, functionName: 'collect', args: [JACKPOT_WALLET, owedNow],
    });
    console.log('collect tx:', hash);
    await waitForSuccess(hash, 'collect');
  } else {
    console.log('nothing owed to jackpot wallet');
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
