const { ethers } = require("ethers");
const fs = require("fs");

const RPC_URL = process.env.RPC_URL;
const PRIVATE_KEY = process.env.JACKPOT_PRIVATE_KEY;

if (!RPC_URL) { console.error("Missing RPC_URL"); process.exit(1); }
if (!PRIVATE_KEY) { console.error("Missing JACKPOT_PRIVATE_KEY"); process.exit(1); }
if (!fs.existsSync("cycle-results.csv")) {
  console.error("Missing cycle-results.csv. Run the snapshot first and download the artifact.");
  process.exit(1);
}

// 1. Parse cycle-results.csv
const csv = fs.readFileSync("cycle-results.csv", "utf8").trim().split("\n");
const header = csv.shift();
if (header !== "rank,address,balance,is_winner,amount_hype") {
  console.error("Unexpected CSV header:", header);
  process.exit(1);
}

const rows = csv.map(line => {
  const [rank, address, balance, isWinner, amountHype] = line.split(",");
  return {
    rank: Number(rank),
    address: address.trim(),
    amountHype: amountHype.trim(),
    isWinner: isWinner === "true"
  };
});

const payoutRows = rows.filter(r => Number(r.amountHype) > 0);
if (payoutRows.length === 0) {
  console.log("No positive payout amounts in cycle-results.csv. Nothing to send.");
  process.exit(0);
}

console.log(`Payout batch: ${payoutRows.length} recipients`);

// 2. Load already-paid hashes (idempotency)
let alreadyPaid = new Set();
if (fs.existsSync("payout-txs.json")) {
  try {
    const existing = JSON.parse(fs.readFileSync("payout-txs.json", "utf8"));
    alreadyPaid = new Set(existing.map(x => x.address.toLowerCase()));
    console.log(`Found ${alreadyPaid.size} already-paid addresses in payout-txs.json, skipping them.`);
  } catch (e) {
    console.warn("Could not parse payout-txs.json, starting fresh.");
  }
}

(async () => {
  const provider = new ethers.JsonRpcProvider(RPC_URL);
  const wallet = new ethers.Wallet(PRIVATE_KEY, provider);

  const balanceWei = await provider.getBalance(wallet.address);
  console.log(`Jackpot wallet address: ${wallet.address}`);
  console.log(`Jackpot wallet balance: ${ethers.formatUnits(balanceWei, 18)} HYPE`);

  const totalNeeded = payoutRows
    .filter(r => !alreadyPaid.has(r.address.toLowerCase()))
    .reduce((sum, r) => sum + ethers.parseUnits(r.amountHype, 18), 0n);

  console.log(`Total needed for remaining payouts: ${ethers.formatUnits(totalNeeded, 18)} HYPE`);

  if (balanceWei < totalNeeded) {
    console.error("Insufficient balance in jackpot wallet to cover payouts + gas.");
    process.exit(1);
  }

  const txs = [];
  for (const r of payoutRows) {
    if (alreadyPaid.has(r.address.toLowerCase())) {
      console.log(`Skipping rank ${r.rank} (${r.address}) — already paid.`);
      continue;
    }

    const value = ethers.parseUnits(r.amountHype, 18);
    console.log(`Sending ${r.amountHype} HYPE to rank ${r.rank} (${r.address})...`);

    const tx = await wallet.sendTransaction({
      to: r.address,
      value
    });

    console.log(`  tx sent: ${tx.hash}`);
    const receipt = await tx.wait();
    console.log(`  confirmed in block ${receipt.blockNumber}`);

    txs.push({
      rank: r.rank,
      address: r.address,
      amountHype: r.amountHype,
      txHash: tx.hash,
      blockNumber: receipt.blockNumber
    });

    // Save after every successful tx so a crash never loses track of who was paid
    const allTxs = [...(fs.existsSync("payout-txs.json")
      ? JSON.parse(fs.readFileSync("payout-txs.json", "utf8"))
      : []), ...txs.slice(-1)];
    fs.writeFileSync("payout-txs.json", JSON.stringify(allTxs, null, 2));
  }

  console.log(`\nAll ${txs.length} payouts confirmed. Saved to payout-txs.json`);
})().catch(e => { console.error(e); process.exit(1); });
