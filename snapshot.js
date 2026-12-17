const { ethers } = require("ethers");
const fs = require("fs");

// --- ENV ---
const RPC_URL = process.env.RPC_URL || "https://rpc.elysium.gg";
const TOKEN_ADDRESS = process.env.TOKEN_ADDRESS;
const JACKPOT_WALLET = process.env.JACKPOT_WALLET;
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

// --- GUARDS ---
if (!TOKEN_ADDRESS) {
  console.error("Missing TOKEN_ADDRESS");
  process.exit(1);
}
if (!JACKPOT_WALLET) {
  console.error("Missing JACKPOT_WALLET");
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
  // First cycle (or first non-dry run): scan from CREATION_BLOCK.
  // Later cycles: scan only from the previous snapshot block + 1.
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
    if (e.args[0] !== ZERO_ADDRESS) registry.add(e.args[0].toLowerCase());
    if (e.args[1] !== ZERO_ADDRESS) registry.add(e.args[1].toLowerCase());
  });
  const added = registry.size - previouslyKnown;
  console.log(`Registry: ${previouslyKnown} → ${registry.size} (+${added} new)`);

  // Save registry before balance checks so even a failed snapshot preserves discovery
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

  // Fail-safe: abort on any lookup failure for a real snapshot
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

  // --- Sort and qualify ---
  balances.sort((a, b) => (b.raw > a.raw ? 1 : b.raw < a.raw ? -1 : 0));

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

  // --- Payout math (integer wei) ---
  const jackpotWei = await provider.getBalance(JACKPOT_WALLET, snapshotBlock);
  const reserveWei = BigInt(Math.floor(GAS_RESERVE_HYPE * 1e18));
  const poolWei = jackpotWei > reserveWei ? jackpotWei - reserveWei : 0n;

  const winnerWei = (poolWei * 80n) / 100n;
  const othersTotalWei = poolWei - winnerWei;

  // Explicit single-qualifier rule: if only one qualifies, they take the full pool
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
    poolWei: poolWei.toString(),
    poolHype: ethers.formatUnits(poolWei, 18),
    top20: results
  };

  fs.writeFileSync("cycle-results.json", JSON.stringify(out, null, 2));

  // CSV: cycle,rank,address,balance,is_winner,amount_wei,amount_hype
  const csvHeader = "cycle,rank,address,balance,is_winner,amount_wei,amount_hype";
  const csvRows = results.map(r =>
    `${CYCLE_ID},${r.rank},${r.address},${r.balance},${r.isWinner},${r.amountWei},${r.amountHype}`
  );
  fs.writeFileSync("cycle-results.csv", [csvHeader, ...csvRows].join("\n"));

  // Advance cycle state only on a real (non-dry) snapshot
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
  console.log(`poolHype: ${ethers.formatUnits(poolWei, 18)}`);
  console.log(`winnerRank: ${winnerIdx + 1} → ${out.winnerAddress}`);
  console.log(`winner amount: ${ethers.formatUnits(winnerAmountWei, 18)} HYPE`);
  console.log(`each other: ${ethers.formatUnits(eachOtherWei, 18)} HYPE`);
})().catch(e => {
  console.error(e);
  process.exit(1);
});
