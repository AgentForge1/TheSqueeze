const { ethers } = require("ethers");
const fs = require("fs");

// --- ENV ---
const RPC_URL = process.env.RPC_URL;
const PRIVATE_KEY = process.env.JACKPOT_PRIVATE_KEY;
const CYCLE_ID = process.env.CYCLE_ID || "genesis";
const EXPECTED_SNAPSHOT_BLOCK = process.env.EXPECTED_SNAPSHOT_BLOCK
  ? parseInt(process.env.EXPECTED_SNAPSHOT_BLOCK, 10)
  : null;
const DRY_RUN = (process.env.DRY_RUN || "false").toLowerCase() === "true";

// --- CONSTANTS ---
const CSV_PATH = "cycle-results.csv";
const META_PATH = "cycle-results.json";
const LEDGER_PATH = "payout-ledger.json";
const RECONCILE_BLOCKS = 2000; // lookback window for on-chain reconciliation

// --- ENV CHECKS ---
if (!RPC_URL) { console.error("Missing RPC_URL"); process.exit(1); }
if (!PRIVATE_KEY) { console.error("Missing JACKPOT_PRIVATE_KEY"); process.exit(1); }
if (!fs.existsSync(CSV_PATH)) {
  console.error(`Missing ${CSV_PATH}. Download the snapshot artifact first.`);
  process.exit(1);
}
if (!fs.existsSync(META_PATH)) {
  console.error(`Missing ${META_PATH}.`);
  process.exit(1);
}

// --- LOAD SNAPSHOT META ---
const meta = JSON.parse(fs.readFileSync(META_PATH, "utf8"));

// Hard checks against the snapshot metadata (independent of workflow)
if (meta.dryRun === true) {
  console.error("Refusing to pay: snapshot metadata says dryRun=true.");
  process.exit(1);
}
if (meta.cycleId !== CYCLE_ID) {
  console.error(`Refusing to pay: cycle mismatch. Artifact=${meta.cycleId} Env=${CYCLE_ID}`);
  process.exit(1);
}
if (EXPECTED_SNAPSHOT_BLOCK !== null && meta.snapshotBlock !== EXPECTED_SNAPSHOT_BLOCK) {
  console.error(`Refusing to pay: snapshotBlock mismatch. Artifact=${meta.snapshotBlock} Env=${EXPECTED_SNAPSHOT_BLOCK}`);
  process.exit(1);
}

// --- CSV PARSE ---
const rawLines = fs.readFileSync(CSV_PATH, "utf8").trim().split("\n");
if (rawLines.length < 2) {
  console.error("CSV is empty.");
  process.exit(1);
}

const header = rawLines.shift();
const expectedHeader = "cycle,rank,address,balance,is_winner,amount_wei,amount_hype";
if (header !== expectedHeader) {
  console.error(`Unexpected CSV header.\n  got:    ${header}\n  expect: ${expectedHeader}`);
  process.exit(1);
}

const rows = rawLines.map((line, i) => {
  const parts = line.split(",");
  if (parts.length !== 7) {
    console.error(`Row ${i + 2} has ${parts.length} columns, expected 7.`);
    process.exit(1);
  }
  const [cycle, rank, address, balance, isWinner, amountWei, amountHype] = parts;
  return {
    cycle: cycle.trim(),
    rank: Number(rank),
    address: address.trim(),
    balance: balance.trim(),
    isWinner: isWinner.trim() === "true",
    amountWei: BigInt(amountWei.trim()),
    amountHype: amountHype.trim()
  };
});

// --- CSV VALIDATION ---
for (const r of rows) {
  if (r.cycle !== CYCLE_ID) {
    console.error(`Row cycle "${r.cycle}" != CYCLE_ID "${CYCLE_ID}". Refusing to pay.`);
    process.exit(1);
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(r.address)) {
    console.error(`Invalid address in row ${r.rank}: ${r.address}`);
    process.exit(1);
  }
  if (r.amountWei < 0n) {
    console.error(`Negative amount in row ${r.rank}: ${r.amountWei}`);
    process.exit(1);
  }
}

// Cross-check CSV total against snapshot JSON pool
const csvTotalWei = rows.reduce((s, r) => s + r.amountWei, 0n);
const snapshotPoolWei = BigInt(meta.poolWei || "0");
if (snapshotPoolWei > 0n && csvTotalWei > snapshotPoolWei) {
  console.error(`CSV total ${csvTotalWei} exceeds snapshot pool ${snapshotPoolWei}.`);
  process.exit(1);
}

const payouts = rows.filter(r => r.amountWei > 0n);
if (payouts.length === 0) {
  console.log("No positive payouts. Nothing to do.");
  process.exit(0);
}

// --- LEDGER (cycle-scoped) ---
function ledgerKey(cycleId, address) {
  return `${cycleId}:${address.toLowerCase()}`;
}

let ledger = {};
if (fs.existsSync(LEDGER_PATH)) {
  try {
    ledger = JSON.parse(fs.readFileSync(LEDGER_PATH, "utf8"));
    console.log(`Loaded ledger with ${Object.keys(ledger).length} entries.`);
  } catch (e) {
    console.warn("Could not parse ledger, starting fresh.");
    ledger = {};
  }
}

function saveLedger() {
  fs.writeFileSync(LEDGER_PATH, JSON.stringify(ledger, null, 2));
}

// --- MAIN ---
(async () => {
  const provider = new ethers.JsonRpcProvider(RPC_URL);
  const wallet = new ethers.Wallet(PRIVATE_KEY, provider);
  const walletAddress = await wallet.getAddress();

  console.log(`Jackpot wallet: ${walletAddress}`);
  const balanceWei = await provider.getBalance(walletAddress);
  console.log(`Balance: ${ethers.formatUnits(balanceWei, 18)} HYPE`);

  // Which payouts still need sending (per ledger)?
  const pending = [];
  for (const p of payouts) {
    const key = ledgerKey(CYCLE_ID, p.address);
    if (ledger[key]) {
      console.log(`[skip] ${p.address} already in ledger for ${CYCLE_ID}: ${ledger[key].txHash}`);
      continue;
    }
    pending.push(p);
  }

  console.log(`Pending payouts: ${pending.length}`);

  // --- ON-CHAIN RECONCILIATION ---
  if (pending.length > 0) {
    console.log(`Reconciling ${pending.length} pending payouts against last ${RECONCILE_BLOCKS} blocks...`);
    const latestBlock = await provider.getBlockNumber();
    const fromBlock = Math.max(0, latestBlock - RECONCILE_BLOCKS);

    const recentSends = new Map();
    for (let b = fromBlock; b <= latestBlock; b++) {
      const blk = await provider.getBlockWithTransactions(b);
      if (!blk || !blk.transactions) continue;
      for (const tx of blk.transactions) {
        if ((tx.from || "").toLowerCase() === walletAddress.toLowerCase()) {
          const to = (tx.to || "").toLowerCase();
          recentSends.set(to, (recentSends.get(to) || 0n) + tx.value);
        }
      }
    }

    for (const p of pending) {
      const seen = recentSends.get(p.address.toLowerCase());
      if (seen && seen >= p.amountWei) {
        console.log(`[reconcile] ${p.address} received ${ethers.formatUnits(seen, 18)} HYPE recently. Recording to ledger.`);
        ledger[ledgerKey(CYCLE_ID, p.address)] = {
          rank: p.rank,
          address: p.address,
          amountWei: p.amountWei.toString(),
          amountHype: p.amountHype,
          txHash: null,
          reconciled: true,
          recordedAt: Date.now()
        };
        saveLedger();
      }
    }
  }

  const remaining = pending.filter(p => !ledger[ledgerKey(CYCLE_ID, p.address)]);
  console.log(`After reconciliation: ${remaining.length} payouts still to send`);

  // --- GAS-AWARE BALANCE CHECK ---
  const totalNeededWei = remaining.reduce((s, p) => s + p.amountWei, 0n);
  const feeData = await provider.getFeeData();
  const gasPrice = feeData.gasPrice ?? feeData.maxFeePerGas ?? 1_000_000_000n;
  const gasPerTx = 21_000n;
  const gasHeadroomWei = gasPrice * gasPerTx * BigInt(remaining.length) * 2n;
  const totalRequiredWei = totalNeededWei + gasHeadroomWei;

  console.log(`Total payout:  ${ethers.formatUnits(totalNeededWei, 18)} HYPE`);
  console.log(`Gas headroom:  ${ethers.formatUnits(gasHeadroomWei, 18)} HYPE`);
  console.log(`Required:      ${ethers.formatUnits(totalRequiredWei, 18)} HYPE`);
  console.log(`Available:     ${ethers.formatUnits(balanceWei, 18)} HYPE`);

  if (balanceWei < totalRequiredWei) {
    console.error("Insufficient balance in jackpot wallet.");
    process.exit(1);
  }

  if (DRY_RUN) {
    console.log("\n[DRY RUN] Not sending transactions. Would send:");
    for (const p of remaining) {
      console.log(`  rank ${p.rank} → ${p.address} : ${p.amountHype} HYPE`);
    }
    return;
  }

  // --- SEND ---
  let sent = 0;
  for (const p of remaining) {
    console.log(`\nSending ${p.amountHype} HYPE → rank ${p.rank} (${p.address})...`);
    try {
      const tx = await wallet.sendTransaction({
        to: p.address,
        value: p.amountWei
      });
      console.log(`  tx: ${tx.hash}`);
      const receipt = await tx.wait();
      console.log(`  confirmed block ${receipt.blockNumber}, status ${receipt.status}`);

      if (receipt.status !== 1) {
        console.error(`  tx FAILED on chain. Not recording.`);
        continue;
      }

      ledger[ledgerKey(CYCLE_ID, p.address)] = {
        rank: p.rank,
        address: p.address,
        amountWei: p.amountWei.toString(),
        amountHype: p.amountHype,
        txHash: tx.hash,
        blockNumber: receipt.blockNumber,
        recordedAt: Date.now()
      };
      saveLedger();
      sent++;
    } catch (e) {
      console.error(`  send failed: ${e.message}`);
    }
  }

  console.log(`\nSent ${sent} / ${remaining.length}. Ledger updated.`);
})().catch(e => { console.error(e); process.exit(1); });
