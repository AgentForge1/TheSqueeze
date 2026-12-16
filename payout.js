const { ethers } = require("ethers");
const fs = require("fs");

const RPC_URL = process.env.RPC_URL;
const PRIVATE_KEY = process.env.JACKPOT_PRIVATE_KEY;

if (!RPC_URL) { console.error("Missing RPC_URL"); process.exit(1); }
if (!PRIVATE_KEY) { console.error("Missing JACKPOT_PRIVATE_KEY"); process.exit(1); }

// Parse cycle-results.csv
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
    address,
    amountHype: amountHype.trim(),
    isWinner: isWinner === "true"
  };
});

const payoutRows = rows.filter(r => Number(r.amountHype) > 0);
console.log(`Payout batch: ${payoutRows.length} recipients`);

(async () => {
  const provider = new ethers.JsonRpcProvider(RPC_URL);
  const wallet = new ethers.Wallet(PRIVATE_KEY, provider);

  const balanceWei = await provider.getBalance(wallet.address);
  console.log(`Jackpot wallet balance: ${ethers.formatUnits(balanceWei, 18)} HYPE`);
  console.log(`Wallet address: ${wallet.address}`);

  const txs = [];
  for (const r of payoutRows) {
    const value = ethers.parseUnits(r.amountHype, 18);
    console.log(`Sending ${r.amountHype} HYPE to rank ${r.rank} (${r.address})...`);
    const tx = await wallet.sendTransaction({
      to: r.address,
      value
    });
    console.log(`  tx sent: ${tx.hash}`);
    txs.push({ rank: r.rank, address: r.address, amountHype: r.amountHype, txHash: tx.hash });
    await tx.wait(); // wait for confirmation before sending next
  }

  fs.writeFileSync("payout-txs.json", JSON.stringify(txs, null, 2));
  console.log(`\nAll ${txs.length} payouts confirmed. Saved to payout-txs.json`);
})().catch(e => { console.error(e); process.exit(1); });
