const { ethers } = require("ethers");
const fs = require("fs");

// --- ENV ---
const RPC_URL = process.env.RPC_URL || "https://rpc.elysium.gg";
const TOKEN_ADDRESS = process.env.TOKEN_ADDRESS;
const JACKPOT_WALLET = process.env.JACKPOT_WALLET;
const SPLITTER_ADDRESS = process.env.SPLITTER_ADDRESS;
const POOL_ID = process.env.POOL_ID;
const LAUNCH_HOOK = process.env.LAUNCH_HOOK || "0x6b1216A40B65c83e9c9e18a562C446697B8cf8EC";
const LAUNCH_LENS = process.env.LAUNCH_LENS || "0xb4c202910C40C3A83F6C55683460790AaEc487d4";
const CREATION_BLOCK = process.env.CREATION_BLOCK
  ? parseInt(process.env.CREATION_BLOCK, 10)
  : null;
const END_TIME_ISO = process.env.END_TIME_ISO;
const SNAPSHOT_BLOCK_OVERRIDE = process.env.SNAPSHOT_BLOCK
  ? parseInt(process.env.SNAPSHOT_BLOCK, 10)
  : null;
const CYCLE_ID = process.env.CYCLE_ID || "genesis";
const DRY_RUN = (process.env.DRY_RUN || "false").toLowerCase() === "true";

// --- CONSTANTS ---
const BURN_ADDRESS = "0x000000000000000000000000000000000000dEaD";
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const GAS_RESERVE_HYPE = 0.05;
const CHUNK = 10000;
const HOLDER_REGISTRY_PATH = "holder-registry.json";
const CYCLE_STATE_PATH = "cycle-state.json";

// --- ABI ---
const ABI = [
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "function balanceOf(address) view returns (uint256)",
  "function decimals() view returns (uint8)"
];

const SPLITTER_ABI = [
  "function owed(address) view returns (uint256)"
];

const LENS_ABI = [
  "function creatorClaimable(address hook, bytes32 poolId) view returns (uint256)"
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
if (!SPLITTER_ADDRESS) {
  console.error("Missing SPLITTER_ADDRESS");
  process.exit(1);
}
if (!POOL_ID) {
  console.error("Missing POOL_ID");
  process.exit(1);
}
if (!CREATION_BLOCK || Number.isNaN(CREATION_BLOCK)) {
  console.error("Missing CREATION_BLOCK (set once after launch, never changes)");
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

function loadCycleState() {
  try {
    return JSON.parse(fs.readFileSync(CYCLE_STATE_PATH, "utf8"));
  } catch {
    return { lastSnapshotBlock: null, nextCycleStartBlock: null };
  }
}

function saveCycleState(state) {
  fs.writeFileSync(CYCLE_STATE_PATH, JSON.stringify(state, null, 2));
}

// Deterministic tie-breaker: balance descending, then address ascending hex (lowercased)
function compareHolders(a, b) {
  if (b.raw > a.raw) return 1;
  if (b.raw < a.raw) return -1;
  const addrA = a.address.toLowerCase();
  const addrB = b.address.toLowerCase();
  if (addrA < addrB) return -1;
  if (addrA > addrB) return 1;
  return 0;
}

// Find the first block STRICTLY after the deadline (timestamp > endTime)
async function findSnapshotBlock(provider, endTimeSeconds) {
  if (endTimeSeconds * 1000 > Date.now()) {
    throw new Error(`END_TIME_ISO ${END_TIME_ISO} is in the future`);
  }
  let lo = 0;
  let hi = await provider.getBlockNumber();
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const b = await provider.getBlock(mid);
    if (b.timestamp > endTimeSeconds) hi = mid;
    else lo = mid + 1;
  }
  const block = await provider.getBlock(lo);
  if (block.timestamp <= endTimeSeconds) {
    throw new Error(`No block strictly after ${END_TIME_ISO} (latest ts=${block.timestamp})`);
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

// Read jackpot components at the snapshot block.
// Returns { walletWei, owedWei, claimableWei, totalWei }
async function readJackpotAtBlock(provider, blockNumber) {
  const walletWei = await provider.getBalance(JACKPOT_WALLET, blockNumber);

  const splitter = new ethers.Contract(SPLITTER_ADDRESS, SPLITTER_ABI, provider);
  const lens = new ethers.Contract(LAUNCH_LENS, LENS_ABI, provider);

  let owedWei = 0n;
  try {
    owedWei = await splitter.owed(JACKPOT_WALLET, { blockTag: blockNumber });
  } catch (e) {
    if (!DRY_RUN) {
      throw new Error(`owed(jackpot) read failed at block ${blockNumber}: ${e.message}`);
    }
    console.warn(`[DRY RUN] owed(jackpot) read failed at block ${blockNumber}: ${e.message}`);
  }

  let claimableWei = 0n;
  try {
    claimableWei = await lens.creatorClaimable(LAUNCH_HOOK, POOL_ID, { blockTag: blockNumber });
  } catch (e) {
    if (!DRY_RUN) {
      throw new Error(`creatorClaimable read failed at block ${blockNumber}: ${e.message}`);
    }
    console.warn(`[DRY RUN] creatorClaimable read failed at block ${blockNumber}: ${e.message}`);
  }

  const futureJackpotWei = (claimableWei * 80n) / 100n;
  const totalWei = walletWei + owedWei + futureJackpotWei;

  return { walletWei, owedWei, claimableWei, totalWei };
}

// --- MAIN ---
(async () => {
  const provider = new ethers.JsonRpcProvider(RPC_URL);
  const token = new ethers.Contract(TOKEN_ADDRESS, ABI, provider);
  const decimals = await token.decimals();

  // --- Resolve snapshot block ---
  let snapshotBlock;
  if (SNAPSHOT_BLOCK_OVERRIDE) {
    snapshotBlock = SNAPSHOT_BLOCK_OVERRIDE;
  } else {
    const endTimeSeconds = Math.floor(new Date(END_TIME_ISO).getTime() / 1000);
    snapshotBlock = await findSnapshotBlock(provider, endTimeSeconds);
  }

  console.log(`creationBlock=${CREATION_BLOCK} snapshotBlock=${snapshotBlock}`);

  // --- Incremental scan range ---
  const cycleState = loadCycleState();
  let scanFrom;
  if (DRY_RUN) {
    scanFrom = Math.max(CREATION_BLOCK, snapshotBlock - 5000);
  } else if (cycleState.nextCycleStartBlock && cycleState.nextCycleStartBlock <= snapshotBlock) {
    scanFrom = cycleState.nextCycleStartBlock;
  } else {
    scanFrom = CREATION_BLOCK;
  }
  console.log(`Scanning transfers from block ${scanFrom} to ${snapshotBlock}`);

  const events = await queryAllTransfers(token, scanFrom, snapshotBlock);

  // --- Holder registry: all-time union ---
  const registry = loadRegistry();
  const previouslyKnown = registry.size;
  events.forEach(e => {
    const from = e.args[0].toLowerCase();
    const to = e.args[1].toLowerCase();
    if (from !== ZERO_ADDRESS.toLowerCase()) registry.add(from);
    if (to !== ZERO_ADDRESS.toLowerCase()) registry.add(to);
  });
  const added = registry.size - previouslyKnown;
  console.log(`Registry: ${previouslyKnown} → ${registry.size} (+${added} new)`);

  if (!DRY_RUN) saveRegistry(registry);

  // --- Excluded addresses ---
  const excluded = new Set([
    TOKEN_ADDRESS.toLowerCase(),
    BURN_ADDRESS.toLowerCase(),
    ZERO_ADDRESS.toLowerCase()
  ]);

  // --- Fail-safe balance lookups ---
  const balances = [];
  const failedLookups = [];
  for (const addr of registry) {
    if (excluded.has(addr)) continue;
    try {
      const bal = await token.balanceOf(addr, { blockTag: snapshotBlock });
      if (bal > 0n) balances.push({ address: addr, raw: bal });
    } catch (e) {
      console.error(`balanceOf FAILED for ${addr}: ${e.message}`);
      failedLookups.push({ address: addr, error: e.message });
    }
  }

  if (!DRY_RUN && failedLookups.length > 0) {
    console.error(`\nAborting: ${failedLookups.length} balance lookups failed.`);
    console.error("Refusing to produce a snapshot that might silently exclude a qualifier.");
    for (const f of failedLookups) {
      console.error(`  ${f.address}: ${f.error}`);
    }
    process.exit(1);
  }
  if (DRY_RUN && failedLookups.length > 0) {
    console.warn(`[DRY RUN] ${failedLookups.length} lookups failed; continuing for test purposes.`);
  }

  // --- Sort and qualify (deterministic tie-breaker) ---
  balances.sort(compareHolders);

  const qualifierCount = Math.min(20, balances.length);
  const top20 = balances.slice(0, qualifierCount);

  if (qualifierCount === 0) {
    console.error("No qualifying holders. Aborting.");
    process.exit(1);
  }
  if (qualifierCount < 20) {
    console.warn(`Only ${qualifierCount} qualifying holders. Winner chosen from those.`);
  }

  // --- Randomness: next block after snapshot ---
  const snap = await provider.getBlock(snapshotBlock);
  const next = await provider.getBlock(snapshotBlock + 1);
  if (!next || !next.hash) {
    throw new Error(`Block ${snapshotBlock + 1} not available yet`);
  }
  const seed = BigInt(next.hash);
  const winnerIdx = Number(seed % BigInt(qualifierCount));

  // --- Payout math (integer wei) — jackpot = wallet + owed + 80% claimable ---
  const { walletWei, owedWei, claimableWei, totalWei } =
    await readJackpotAtBlock(provider, snapshotBlock);

  const reserveWei = BigInt(Math.floor(GAS_RESERVE_HYPE * 1e18));
  const poolWei = totalWei > reserveWei ? totalWei - reserveWei : 0n;

  const winnerWei = (poolWei * 80n) / 100n;
  const othersTotalWei = poolWei - winnerWei;

  let eachOtherWei;
  if (qualifierCount === 1) {
    eachOtherWei = 0n;
  } else {
    eachOtherWei = othersTotalWei / BigInt(qualifierCount - 1);
  }
  const winnerAmountWei = qualifierCount === 1 ? poolWei : winnerWei;

  const results = top20.map((h, i) => {
    const isWinner = i === winnerIdx;
    const amountWei = isWinner ? winnerAmountWei : eachOtherWei;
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
    creationBlock: CREATION_BLOCK,
    scanFrom,
    snapshotBlock,
    snapshotBlockHash: snap.hash,
    randomnessBlockHash: next.hash,
    randomSeed: seed.toString(),
    winnerRank: winnerIdx + 1,
    winnerAddress: winner ? winner.address : null,
    qualifierCount,
    jackpotWallet: JACKPOT_WALLET,
    jackpotComponents: {
      walletWei: walletWei.toString(),
      owedWei: owedWei.toString(),
      claimableWei: claimableWei.toString(),
      futureJackpotWei: ((claimableWei * 80n) / 100n).toString(),
      totalWei: totalWei.toString()
    },
    poolWei: poolWei.toString(),
    poolHype: ethers.formatUnits(poolWei, 18),
    top20: results
  };

  fs.writeFileSync("cycle-results.json", JSON.stringify(out, null, 2));

  const csvHeader = "cycle,rank,address,balance,is_winner,amount_wei,amount_hype";
  const csvRows = results.map(r =>
    `${CYCLE_ID},${r.rank},${r.address},${r.balance},${r.isWinner},${r.amountWei},${r.amountHype}`
  );
  fs.writeFileSync("cycle-results.csv", [csvHeader, ...csvRows].join("\n"));

  if (!DRY_RUN) {
    saveCycleState({
      lastSnapshotBlock: snapshotBlock,
      nextCycleStartBlock: snapshotBlock + 1
    });
  }

  console.log("\n=== SUMMARY ===");
  console.log(`cycleId: ${CYCLE_ID}`);
  console.log(`dryRun: ${DRY_RUN}`);
  console.log(`scanFrom: ${scanFrom}`);
  console.log(`snapshotBlock: ${snapshotBlock}`);
  console.log(`qualifierCount: ${qualifierCount}`);
  console.log(`jackpot wallet: ${ethers.formatUnits(walletWei, 18)} HYPE`);
  console.log(`jackpot owed:   ${ethers.formatUnits(owedWei, 18)} HYPE`);
  console.log(`80% claimable:  ${ethers.formatUnits((claimableWei * 80n) / 100n, 18)} HYPE`);
  console.log(`poolHype: ${ethers.formatUnits(poolWei, 18)}`);
  console.log(`winnerRank: ${winnerIdx + 1} → ${out.winnerAddress}`);
  console.log(`winner amount: ${ethers.formatUnits(winnerAmountWei, 18)} HYPE`);
  console.log(`each other: ${ethers.formatUnits(eachOtherWei, 18)} HYPE`);
})().catch(e => {
  console.error(e);
  process.exit(1);
});
