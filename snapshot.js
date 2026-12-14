const { ethers } = require("ethers");
const fs = require("fs");

const RPC_URL = "https://rpc.elysium.gg";
const TOKEN_ADDRESS = "0xYOUR_TOKEN_CONTRACT_ADDRESS";
const BURN_ADDRESS = "0x000000000000000000000000000000000000dEaD";
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

// Inputs (from GitHub Actions env)
const END_TIME_ISO = process.env.END_TIME_ISO;   // e.g. "2026-12-31T23:59:59Z"
const CREATION_BLOCK = parseInt(process.env.CREATION_BLOCK || "0", 10);
const DRY_RUN = (process.env.DRY_RUN || "false").toLowerCase() === "true";
const DRY_RUN_BLOCK = process.env.DRY_RUN_BLOCK ? parseInt(process.env.DRY_RUN_BLOCK, 10) : null;

const ABI = [
    "event Transfer(address indexed from, address indexed to, uint256 value)",
    "function balanceOf(address) view returns (uint256)",
    "function decimals() view returns (uint8)"
];

async function findSnapshotBlock(provider, endTimeSeconds) {
    let latest = await provider.getBlockNumber();
    let lo = CREATION_BLOCK;
    let hi = latest;
    while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        const block = await provider.getBlock(mid);
        if (block.timestamp >= endTimeSeconds) hi = mid;
        else lo = mid + 1;
    }
    return lo;
}

async function main() {
    const provider = new ethers.JsonRpcProvider(RPC_URL);
    const token = new ethers.Contract(TOKEN_ADDRESS, ABI, provider);
    const decimals = await token.decimals();

    let snapshotBlock;
    if (DRY_RUN) {
        if (DRY_RUN_BLOCK) snapshotBlock = DRY_RUN_BLOCK;
        else snapshotBlock = await provider.getBlockNumber() - 10; // recent block
        console.log(`[DRY RUN] Using snapshot block ${snapshotBlock}`);
    } else {
        const endTimeSeconds = Math.floor(new Date(END_TIME_ISO).getTime() / 1000);
        snapshotBlock = await findSnapshotBlock(provider, endTimeSeconds);
        console.log(`Snapshot block resolved from ${END_TIME_ISO}: ${snapshotBlock}`);
    }

    const nextBlock = await provider.getBlock(snapshotBlock + 1);
    const randomSeed = BigInt(nextBlock.hash);
    const winnerIndex = Number(randomSeed % 20n);

    const scanFrom = DRY_RUN ? Math.max(CREATION_BLOCK, snapshotBlock - 5000) : CREATION_BLOCK;

    const filter = token.filters.Transfer();
    const events = await token.queryFilter(filter, scanFrom, snapshotBlock);
    const holders = new Set();
    events.forEach(e => {
        if (e.args[0] !== ZERO_ADDRESS) holders.add(e.args[0]);
        if (e.args[1] !== ZERO_ADDRESS) holders.add(e.args[1]);
    });
    console.log(`Unique holders: ${holders.size}`);

    const balances = [];
    for (const address of holders) {
        if (address.toLowerCase() === BURN_ADDRESS.toLowerCase()) continue;
        try {
            const bal = await token.balanceOf(address, { blockTag: snapshotBlock });
            if (bal > 0n) balances.push({
                address,
                raw: bal,
                formatted: ethers.formatUnits(bal, decimals)
            });
        } catch (e) { console.error(address, e.message); }
    }

    balances.sort((a, b) => (b.raw > a.raw ? 1 : b.raw < a.raw ? -1 : 0));
    const top20 = balances.slice(0, 20);

    const results = top20.map((h, i) => ({
        rank: i + 1,
        address: h.address,
        balance: h.formatted,
        isWinner: i === winnerIndex
    }));
    const winner = results.find(r => r.isWinner);

    const output = {
        endTimeIso: END_TIME_ISO,
        snapshotBlock,
        snapshotBlockHash: nextBlock.hash,
        randomSeed: randomSeed.toString(),
        winnerRank: winnerIndex + 1,
        winnerAddress: winner?.address ?? "None",
        top20: results
    };

    fs.writeFileSync("cycle-results.json", JSON.stringify(output, null, 2));

    // CSV for Smithii / bulk sender
    const csvLines = ["address,amount"];
    const prizePoolCheck = results; // no pool math here — payout amounts set manually
    results.forEach(r => csvLines.push(`${r.address},0`));
    fs.writeFileSync("cycle-results.csv", csvLines.join("\n"));

    console.log(JSON.stringify(output, null, 2));
}

main().catch(err => { console.error(err); process.exit(1); });
