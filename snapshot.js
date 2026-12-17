const { ethers } = require("ethers");
const fs = require("fs");

// --- ENV ---
const RPC_URL = process.env.RPC_URL || "https://rpc.elysium.gg";
const TOKEN_ADDRESS = process.env.TOKEN_ADDRESS;
const JACKPOT_WALLET = process.env.JACKPOT_WALLET;
const END_TIME_ISO = process.env.END_TIME_ISO;
const SNAPSHOT_BLOCK_OVERRIDE = process.env.SNAPSHOT_BLOCK || null;
const CYCLE_ID = process.env.CYCLE_ID || "genesis";
const DRY_RUN = (process.env.DRY_RUN || "false").toLowerCase() === "true";

// --- CONSTANTS ---
const BURN_ADDRESS = "0x000000000000000000000000000000000000dEaD";
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const GAS_RESERVE_HYPE = 0.05;
const CHUNK = 10000;
const HOLDER_REGISTRY_PATH = "holder-registry.json";

// --- ABI ---
const ABI = [
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "function balanceOf(address) view returns (uint256)",
  "function decimals() view returns (uint8)"
];

// --- GUARDS ---
if (!TOKEN_ADDRESS) {
  console.error("Missing TOKEN_ADDRESS");
  process.exit(1);
}
if (!JACKPOT_WALLET) {
  console.error("Missing JACKPOT_WALLET");
  process.exit(1);
}
if (!END_TIME_ISO && !SNAPSHOT_BLOCK_OVERRIDE) {
  console.error("Missing END_TIME_ISO or SNAPSHOT_BLOCK");
  process.exit(1);
}

// --- HELPERS ---
function loadRegistry() {
  try {
    const arr = JSON.parse(fs.readFileSync(HOLDER_REGISTRY_PATH, "utf8"));
    if (!Array.isArray(arr)) return new Set();
    return new Set(arr.map(a => a.toLowerCase()));
  } catch {
    return new Set();
  }
}

function saveRegistry(set) {
  fs.writeFileSync(HOLDER_REGISTRY_PATH, JSON.stringify([...set].sort(), null, 2));
}

async function findCreationBlock(token, provider) {
  let lo = 0;
  let hi = await provider.getBlockNumber();
  const filter = token.filters.Transfer();
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const ev = await token.queryFilter(filter, mid, mid);
    if (ev.length > 0) {
      hi = mid;
    } else {
      const head = await provider.getBlockNumber();
      const later = await token.queryFilter(filter, mid, Math.min(mid + 1000, head));
      if (later.length > 0) hi = mid + 1000;
      else lo = mid + 1;
    }
  }
  return lo;
}

async function findSnapshotBlock(provider, endTimeSeconds) {
  if (endTimeSeconds * 1000 > Date.now()) {
    throw new Error(`END_TIME_ISO ${END_TIME_ISO} is in the future`);
  }
  let lo = 0;
  let hi = await provider.getBlockNumber();
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const b = await provider.getBlock(mid);
    if (b.timestamp >= endTimeSeconds) hi = mid;
    else lo = mid + 1;
  }
  const block = await provider.getBlock(lo);
  if (block.timestamp < endTimeSeconds) {
    throw new Error(`No block at or after ${END_TIME_ISO}`);
  }
  return lo;
}

async function queryAllTransfers(token, from, to) {
  const filter = token.filters.Transfer();
  const all = [];
  for (let s = from; s <= to; s += CHUNK) {
    const e = Math.min(s + CHUNK - 1, to);
    const chunk = await token.queryFilter(filter, s, e);
    all.push(...chunk);
  }
  return all;
}

// --- MAIN ---
(async () => {
  const provider = new ethers.JsonRpcProvider(RPC_URL);
  const token = new ethers.Contract(TOKEN_ADDRESS, ABI, provider);
  const decimals = await token.decimals();

  // Resolve snapshot block
  let snapshotBlock;
  if (SNAPSHOT_BLOCK_OVERRIDE) {
    snapshotBlock = parseInt(SNAPSHOT_BLOCK_OVERRIDE, 10);
  } else {
    const endTimeSeconds = Math.floor(new Date(END_TIME_ISO).getTime() / 1000);
    snapshotBlock = await findSnapshotBlock(provider, endTimeSeconds);
  }

  const creationBlock = await findCreationBlock(token, provider);
  console.log(`creationBlock=${creationBlock} snapshotBlock=${snapshotBlock}`);

  // Discover holders: union of registry (all-time) + transfers in scan range
  const registry = loadRegistry();
  const scanFrom = DRY_RUN
    ? Math.max(creationBlock, snapshotBlock - 5000)
    : creationBlock;
  const events = await queryAllTransfers(token, scanFrom, snapshotBlock);

  const holders = new Set(registry);
  events.forEach(e => {
    if (e.args[0] !== ZERO_ADDRESS) holders.add(e.args[0].toLowerCase());
    if (e.args[1] !== ZERO_ADDRESS) holders.add(e.args[1].toLowerCase());
  });

  if (!DRY_RUN) saveRegistry(holders);
  console.log(`Total holders considered: ${holders.size}`);

  // Excluded: token contract, burn, zero
  const excluded = new Set([
    TOKEN_ADDRESS.toLowerCase(),
    BURN_ADDRESS.toLowerCase(),
    ZERO_ADDRESS.toLowerCase()
  ]);

  // Balance check for every candidate holder at the snapshot block
  const balances = [];
  for (const addr of holders) {
    if (excluded.has(addr)) continue;
    try {
      const bal = await token.balanceOf(addr, { blockTag: snapshotBlock });
      if (bal > 0n) balances.push({ address: addr, raw: bal });
    } catch (e) {
      console.warn(`balanceOf failed for ${addr}: ${e.message}`);
    }
  }

  balances.sort((a, b) => (b.raw > a.raw ? 1 : b.raw < a.raw ? -1 : 0));

  // Qualifier count: min(20, holders with balance)
  const qualifierCount = Math.min(20, balances.length);
  const top20 = balances.slice(0, qualifierCount);

  if (qualifierCount < 20) {
    console.warn(`Only ${qualifierCount} qualifying holders. Winner will be chosen from those.`);
  }
  if (qualifierCount === 0) {
    console.error("No qualifying holders. Aborting.");
    process.exit(1);
  }

  // Randomness: next block hash after snapshot
  const snap = await provider.getBlock(snapshotBlock);
  const next = await provider.getBlock(snapshotBlock + 1);
  if (!next || !next.hash) {
    throw new Error(`Block ${snapshotBlock + 1} not available`);
  }
  const seed = BigInt(next.hash);
  const winnerIdx = Number(seed % BigInt(qualifierCount));

  // Payout math — integer wei, no floating point
  const jackpotWei = await provider.getBalance(JACKPOT_WALLET, snapshotBlock);
  const reserveWei = BigInt(Math.floor(GAS_RESERVE_HYPE * 1e18));
  const poolWei = jackpotWei > reserveWei ? jackpotWei - reserveWei : 0n;

  const winnerWei = (poolWei * 80n) / 100n;
  const othersTotalWei = poolWei - winnerWei;
  const othersCount = BigInt(Math.max(qualifierCount - 1, 1));
  const eachOtherWei = othersTotalWei / othersCount;

  const results = top20.map((h, i) => {
    const isWinner = i === winnerIdx;
    const amountWei = isWinner ? winnerWei : eachOtherWei;
    return {
      rank: i + 1,
      address: h.address,
      balance: ethers.formatUnits(h.raw, decimals),
      isWinner,
      amountWei: amountWei.toString(),
      amountHype: ethers.formatUnits(amountWei, 18)
    };
  });

  const winner = results.find(r => r.isWinner);

  const out = {
    cycleId: CYCLE_ID,
    dryRun: DRY_RUN,
    endTimeIso: END_TIME_ISO || null,
    creationBlock,
    snapshotBlock,
    snapshotBlockHash: snap.hash,
    randomnessBlockHash: next.hash,
    randomSeed: seed.toString(),
    winnerRank: winnerIdx + 1,
    winnerAddress: winner ? winner.address : null,
    qualifierCount,
    jackpotWallet: JACKPOT_WALLET,
    poolWei: poolWei.toString(),
    poolHype: ethers.formatUnits(poolWei, 18),
    top20: results
  };

  fs.writeFileSync("cycle-results.json", JSON.stringify(out, null, 2));

  // CSV header matches payout.js parser
  const csvHeader = "cycle,rank,address,balance,is_winner,amount_wei,amount_hype";
  const csvRows = results.map(r =>
    `${CYCLE_ID},${r.rank},${r.address},${r.balance},${r.isWinner},${r.amountWei},${r.amountHype}`
  );
  fs.writeFileSync("cycle-results.csv", [csvHeader, ...csvRows].join("\n"));

  console.log("\n=== SUMMARY ===");
  console.log(`cycleId: ${CYCLE_ID}`);
  console.log(`dryRun: ${DRY_RUN}`);
  console.log(`snapshotBlock: ${snapshotBlock}`);
  console.log(`qualifierCount: ${qualifierCount}`);
  console.log(`poolHype: ${ethers.formatUnits(poolWei, 18)}`);
  console.log(`winnerRank: ${winnerIdx + 1} → ${out.winnerAddress}`);
  console.log(`winner: ${ethers.formatUnits(winnerWei, 18)} HYPE`);
  console.log(`each other: ${ethers.formatUnits(eachOtherWei, 18)} HYPE`);
})().catch(e => {
  console.error(e);
  process.exit(1);
});
