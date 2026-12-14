const { ethers } = require("ethers");
const fs = require("fs");

// --- CONFIG ---
const RPC_URL = "https://rpc.elysium.gg";
const TOKEN_ADDRESS = "0xYOUR_TOKEN_CONTRACT_ADDRESS";
const SNAPSHOT_BLOCK = process.env.SNAPSHOT_BLOCK || 12345678;
const CREATION_BLOCK = 1000000;
const BURN_ADDRESS = "0x000000000000000000000000000000000000dEaD";
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

const ABI = [
    "event Transfer(address indexed from, address indexed to, uint256 value)",
    "function balanceOf(address) view returns (uint256)",
    "function decimals() view returns (uint8)"
];

async function main() {
    console.log("Starting snapshot script...");
    const provider = new ethers.JsonRpcProvider(RPC_URL);
    const token = new ethers.Contract(TOKEN_ADDRESS, ABI, provider);

    const decimals = await token.decimals();
    console.log(`Token decimals: ${decimals}`);

    console.log(`Fetching block hash for block ${SNAPSHOT_BLOCK + 1}...`);
    const nextBlock = await provider.getBlock(SNAPSHOT_BLOCK + 1);
    const randomSeed = BigInt(nextBlock.hash);
    const winnerIndex = Number(randomSeed % 20n);
    console.log(`Random Seed: ${randomSeed}`);
    console.log(`Winner Index (0-19): ${winnerIndex}`);

    console.log("Scanning for all holders...");
    const filter = token.filters.Transfer();
    const events = await token.queryFilter(filter, CREATION_BLOCK, SNAPSHOT_BLOCK);
    
    const holders = new Set();
    events.forEach(event => {
        if (event.args[0] !== ZERO_ADDRESS) holders.add(event.args[0]);
        if (event.args[1] !== ZERO_ADDRESS) holders.add(event.args[1]);
    });
    console.log(`Found ${holders.size} unique addresses.`);

    console.log("Fetching balances at snapshot block...");
    const balances = [];
    for (const address of holders) {
        if (address.toLowerCase() === BURN_ADDRESS.toLowerCase()) continue;
        
        try {
            const balance = await token.balanceOf(address, { blockTag: SNAPSHOT_BLOCK });
            if (balance > 0n) {
                balances.push({
                    address: address,
                    balance: balance,
                    formattedBalance: ethers.formatUnits(balance, decimals)
                });
            }
        } catch (e) {
            console.error(`Error fetching balance for ${address}:`, e.message);
        }
    }

    balances.sort((a, b) => {
        if (b.balance > a.balance) return 1;
        if (b.balance < a.balance) return -1;
        return 0;
    });

    const top20 = balances.slice(0, 20);
    if (top20.length < 20) console.warn("Warning: Fewer than 20 holders found.");

    const results = top20.map((holder, index) => ({
        rank: index + 1,
        address: holder.address,
        balance: holder.formattedBalance,
        isWinner: (index === winnerIndex)
    }));

    const winner = results.find(r => r.isWinner);

    const output = {
        snapshotBlock: SNAPSHOT_BLOCK,
        blockHash: nextBlock.hash,
        randomSeed: randomSeed.toString(),
        winnerIndex: winnerIndex + 1,
        winnerAddress: winner ? winner.address : "None",
        top20: results
    };

    console.log("\n--- SNAPSHOT RESULTS ---");
    console.log(JSON.stringify(output, null, 2));

    fs.writeFileSync("cycle-results.json", JSON.stringify(output, null, 2));
    console.log("\nResults saved to cycle-results.json");
}

main().catch(console.error);
