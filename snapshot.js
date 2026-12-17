const { ethers } = require("ethers");
const fs = require("fs");

const RPC_URL = process.env.RPC_URL || "https://rpc.elysium.gg";
const TOKEN_ADDRESS = process.env.TOKEN_ADDRESS;
const JACKPOT_WALLET = process.env.JACKPOT_WALLET;
const BURN_ADDRESS = "0x000000000000000000000000000000000000dEaD";
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

const END_TIME_ISO = process.env.END_TIME_ISO;
const SNAPSHOT_BLOCK_OVERRIDE = process.env.SNAPSHOT_BLOCK || null;
const CYCLE_ID = process.env.CYCLE_ID || "genesis";
const DRY_RUN = (process.env.DRY_RUN || "false").toLowerCase() === "true";

const GAS_RESERVE_HYPE = 0.05;
const CHUNK = 10000;

if (!TOKEN_ADDRESS) throw new Error("Missing TOKEN_ADDRESS");
if (!END_TIME_ISO && !SNAPSHOT_BLOCK_OVERRIDE) throw new Error("Missing END_TIME_ISO or SNAPSHOT_BLOCK");

const ABI = [
    "event Transfer(address indexed from, address indexed to, uint256 value)",
    "function balanceOf(address) view returns (uint256)",
    "function decimals() view returns (uint8)"
];

const HOLDER_REGISTRY_PATH = "holder-registry.json";

function loadRegistry() {
    try {
        return new Set(JSON.parse(fs.readFileSync(HOLDER_REGISTRY_PATH, "utf8")));
    } catch { return new Set(); }
}

function saveRegistry(set) {
    fs.writeFileSync(HOLDER_REGISTRY_PATH, JSON.stringify([...set], null, 2));
}

async function findCreationBlock(token, provider) {
    let lo = 0, hi = await provider.getBlockNumber();
    const filter = token.filters.Transfer();
    while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        const ev = await token.queryFilter(filter, mid, mid);
        if (ev.length > 0) hi = mid;
        else {
            const later = await token.queryFilter(filter, mid, Math.min(mid + 1000, await provider.getBlockNumber()));
            if (later.length > 0) hi = mid + 1000;
            else lo = mid + 1;
        }
    }
    return lo;
}

async function findSnapshotBlock(provider, endTimeSeconds) {
    const latest = await provider.getBlockNumber();
    if (endTimeSeconds * 1000 > Date.now()) {
        throw new Error("END_TIME_ISO is in the future");
    }
    let lo = 0, hi = latest;
    while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        const b = await provider.getBlock(mid);
        if (b.timestamp >= endTimeSeconds) hi = mid;
        else lo = mid + 1;
    }
    const block = await provider.getBlock(lo);
    if (block.timestamp < endTimeSeconds) {
        throw new Error(`No block at or after ${END_TIME_ISO} (latest timestamp ${block.timestamp})`);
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

(async () => {
    const provider = new ethers.JsonRpcProvider(RPC_URL);
    const token = new ethers.Contract(TOKEN_ADDRESS, ABI, provider);
    const decimals = await token.decimals();

    let snapshotBlock;
    if (SNAPSHOT_BLOCK_OVERRIDE) {
        snapshotBlock = parseInt(SNAPSHOT_BLOCK_OVERRIDE, 10);
    } else {
        const endTimeSeconds = Math.floor(new Date(END_TIME_ISO).getTime() / 1000);
        snapshotBlock = await findSnapshotBlock(provider, endTimeSeconds);
    }

    const creationBlock = await findCreationBlock(token, provider);
    console.log(`creationBlock=${creationBlock} snapshotBlock=${snapshotBlock}`);

    // CRITICAL 1 FIX: discover holders from the registry as well as current-cycle transfers
    const registry = loadRegistry();
    const scanFrom = DRY_RUN ? Math.max(creationBlock, snapshotBlock - 5000) : creationBlock;
    const events = await queryAllTransfers(token, scanFrom, snapshotBlock);

    const holders = new Set(registry);
    events.forEach(e => {
        if (e.args[0] !== ZERO_ADDRESS) holders.add(e.args[0]);
        if (e.args[1] !== ZERO_ADDRESS) holders.add(e.args[1]);
    });

    // Save the union so future cycles don't miss dormant holders
    if (!DRY_RUN) saveRegistry(holders);
    console.log(`Total holders considered: ${holders.size}`);

    // Exclude the token contract, burn address, zero
    const excluded = new Set([TOKEN_ADDRESS.toLowerCase(), BURN_ADDRESS.toLowerCase(), ZERO_ADDRESS.toLowerCase()]);

    const balances = [];
    for (const addr of holders) {
        if (excluded.has(addr.toLowerCase())) continue;
        const bal = await token.balanceOf(addr, { blockTag: snapshotBlock });
        if (bal > 0n) balances.push({ address: addr, raw: bal });
    }

    balances.sort((a, b) => (b.raw > a.raw ? 1 : b.raw < a.raw ? -1 : 0));
    const qualifierCount = Math.min(20, balances.length);
    const top20 = balances.slice(0, qualifierCount);

    const snap = await provider.getBlock(snapshotBlock);
    const next = await provider.getBlock(snapshotBlock + 1);
    const seed = BigInt(next.hash);
    const winnerIdx = Number(seed % BigInt(qualifierCount));

    // Integer math for payouts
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
        endTimeIso: END_TIME_ISO,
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
    fs.writeFileSync("cycle-results.csv",
        ["cycle,rank,address,balance,is_winner,amount_wei,amount_hype",
         ...results.map(r => `${CYCLE_ID},${r.rank},${r.address},${r.balance},${r.isWinner},${r.amountWei},${r.amountHype}`)
        ].join("\n"));

    console.log(`winnerRank: ${winnerIdx + 1} → ${out.winnerAddress}`);
    console.log(`qualifierCount: ${qualifierCount}`);
})().catch(e => { console.error(e); process.exit(1); });
