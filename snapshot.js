const { ethers } = require("ethers");
const fs = require("fs");

const RPC_URL = process.env.RPC_URL;
const TOKEN_ADDRESS = process.env.TOKEN_ADDRESS;
const JACKPOT_WALLET = process.env.JACKPOT_WALLET || "0x4f8537271bdca3746312b165f7960dcf89e205ef";
const BURN = "0x000000000000000000000000000000000000dEaD";
const ZERO = "0x0000000000000000000000000000000000000000";
const GAS_RESERVE_HYPE = 0.05;
const CHUNK = 90;
const DRY_RUN_BLOCKS = 5000;
const STATE_FILE = "cycle-state.json";

const END_TIME_ISO = process.env.END_TIME_ISO;
const DRY_RUN = (process.env.DRY_RUN || "false").toLowerCase() === "true";

if (!TOKEN_ADDRESS) { console.error("Missing TOKEN_ADDRESS"); process.exit(1); }
if (!END_TIME_ISO)   { console.error("Missing END_TIME_ISO");   process.exit(1); }
if (!RPC_URL)        { console.error("Missing RPC_URL");        process.exit(1); }

const ABI = [
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "function balanceOf(address) view returns (uint256)",
  "function decimals() view returns (uint8)"
];

function makeProvider() {
  const p = new ethers.JsonRpcProvider(RPC_URL, undefined, { staticNetwork: true });
  const orig = p.send.bind(p);
  p.send = (method, params) =>
    Promise.race([
      orig(method, params),
      new Promise((_, rej) => setTimeout(() => rej(new Error(`RPC timeout: ${method}`)), 30000)),
    ]);
  return p;
}

function loadCycleStart(defaultStart) {
  if (DRY_RUN) return defaultStart;
  if (fs.existsSync(STATE_FILE)) {
    try {
      const s = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
      if (typeof s.nextCycleStartBlock === "number") {
        console.log(`Loaded nextCycleStartBlock=${s.nextCycleStartBlock} from ${STATE_FILE}`);
        return s.nextCycleStartBlock;
      }
    } catch (e) {
      console.warn(`Could not read ${STATE_FILE}, starting from default: ${e.message}`);
    }
  }
  console.log(`No valid ${STATE_FILE}, starting from block ${defaultStart}`);
  return defaultStart;
}

function saveCycleState(snapshotBlock) {
  const state = {
    lastSnapshotBlock: snapshotBlock,
    nextCycleStartBlock: snapshotBlock + 1,
    updatedAt: new Date().toISOString()
  };
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
  console.log(`Saved ${STATE_FILE}: nextCycleStartBlock=${state.nextCycleStartBlock}`);
}

async function findSnapshotBlock(provider, endTimeSeconds) {
  let lo = 0, hi = await provider.getBlockNumber();
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const b = await provider.getBlock(mid);
    if (b.timestamp >= endTimeSeconds) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

async function queryAll(token, from, to) {
  const filter = token.filters.Transfer();
  const all = [];
  let count = 0;
  const total = to - from + 1;
  for (let s = from; s <= to; s += CHUNK) {
    const e = Math.min(s + CHUNK - 1, to);
    const chunk = await token.queryFilter(filter, s, e);
    all.push(...chunk);
    count++;
    if (count % 100 === 0) {
      console.log(`  scanned ${count} chunks (${((s - from) / total * 100).toFixed(1)}%), ${all.length} events so far`);
    }
    await new Promise(r => setTimeout(r, 100));
  }
  return all;
}

(async () => {
  const provider = makeProvider();
  const token = new ethers.Contract(TOKEN_ADDRESS, ABI, provider);
  const decimals = await token.decimals();

  const endTimeSeconds = Math.floor(new Date(END_TIME_ISO).getTime() / 1000);
  const snapshotBlock = await findSnapshotBlock(provider, endTimeSeconds);

  const defaultStart = DRY_RUN ? Math.max(0, snapshotBlock - DRY_RUN_BLOCKS) : 0;
  const creationBlock = loadCycleStart(defaultStart);

  console.log(`cycleStart=${creationBlock} snapshotBlock=${snapshotBlock} (${snapshotBlock - creationBlock + 1} blocks)`);
  console.log(`DRY_RUN=${DRY_RUN}`);

  const events = await queryAll(token, creationBlock, snapshotBlock);
  console.log(`found ${events.length} Transfer events`);

  const holders = new Set();
  events.forEach(e => {
    if (e.args[0] !== ZERO) holders.add(e.args[0]);
    if (e.args[1] !== ZERO) holders.add(e.args[1]);
  });

  const balances = [];
  for (const addr of holders) {
    if (addr.toLowerCase() === BURN.toLowerCase()) continue;
    const bal = await token.balanceOf(addr, { blockTag: snapshotBlock });
    if (bal > 0n) balances.push({ address: addr, raw: bal, formatted: ethers.formatUnits(bal, decimals) });
  }

  balances.sort((a, b) => (b.raw > a.raw ? 1 : b.raw < a.raw ? -1 : 0));
  const top20 = balances.slice(0, 20);

  const snap = await provider.getBlock(snapshotBlock);
  const next = await provider.getBlock(snapshotBlock + 1);
  const seed = BigInt(next.hash);
  const winnerIdx = Number(seed % 20n);

  const jackpotWei = await provider.getBalance(JACKPOT_WALLET, snapshotBlock);
  const jackpotHype = Number(ethers.formatUnits(jackpotWei, 18));
  const prizePool = Math.max(0, jackpotHype - GAS_RESERVE_HYPE);

  const winnerAmount = prizePool * 0.8;
  const otherAmount = (prizePool * 0.2) / 19;

  const results = top20.map((h, i) => {
    const isWinner = i === winnerIdx;
    const amount = isWinner ? winnerAmount : otherAmount;
    return {
      rank: i + 1,
      address: h.address,
      balance: h.formatted,
      isWinner,
      amountHype: amount.toFixed(6)
    };
  });

  const out = {
    endTimeIso: END_TIME_ISO,
    creationBlock,
    snapshotBlock,
    snapshotBlockHash: snap.hash,
    randomnessBlockHash: next.hash,
    randomSeed: seed.toString(),
    jackpotWallet: JACKPOT_WALLET,
    jackpotBalanceHype: jackpotHype.toFixed(6),
    prizePoolHype: prizePool.toFixed(6),
    winnerRank: winnerIdx + 1,
    winnerAddress: top20[winnerIdx]?.address ?? "None",
    holderCount: balances.length,
    top20: results
  };

  fs.writeFileSync("cycle-results.json", JSON.stringify(out, null, 2));
  fs.writeFileSync("cycle-results.csv",
    ["rank,address,balance,is_winner,amount_hype",
     ...results.map(r => `${r.rank},${r.address},${r.balance},${r.isWinner},${r.amountHype}`)
    ].join("\n"));

  if (!DRY_RUN) {
    saveCycleState(snapshotBlock);
  } else {
    console.log("DRY_RUN: not updating cycle-state.json");
  }

  console.log("\n=== SUMMARY ===");
  console.log(`snapshotBlock: ${snapshotBlock}`);
  console.log(`jackpot: ${jackpotHype.toFixed(4)} HYPE (prize pool ${prizePool.toFixed(4)} after ${GAS_RESERVE_HYPE} reserve)`);
  console.log(`winnerRank: ${winnerIdx + 1} → ${out.winnerAddress} (${winnerAmount.toFixed(4)} HYPE)`);
  console.log(`19 others: ${otherAmount.toFixed(4)} HYPE each`);
  console.log(`top20 length: ${results.length}`);
})().catch(e => { console.error(e); process.exit(1); });
