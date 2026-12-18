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
const RECONCILE_BLOCKS = 2000;

// --- ENV CHECKS ---
if (!RPC_URL) { console.error("Missing RPC_URL"); process.exit(1); }
if (!PRIVATE_KEY) { console.error("Missing JACKPOT_PRIVATE_KEY"); process.exit(1); }
if (!fs.existsSync(CSV_PATH)) { console.error(`Missing ${CSV_PATH}`); process.exit(1); }
if (!fs.existsSync(META_PATH)) { console.error(`Missing ${META_PATH}`); process.exit(1); }

// --- LOAD META ---
const meta = JSON.parse(fs.readFileSync(META_PATH, "utf8"));

if (meta.dryRun === true) {
  console.error("Refusing to pay: snapshot metadata says dryRun=true.");
  process.exit(1);
}
if (meta.cycleId !== CYCLE_ID) {
  console.error(`Refusing to pay: cycle mismatch. artifact=${meta.cycleId} env=${CYCLE_ID}`);
  process.exit(1);
}
if (EXPECTED_SNAPSHOT_BLOCK !== null && meta.snapshotBlock !== EXPECTED_SNAPSHOT_BLOCK) {
  console.error(`Refusing to pay: snapshotBlock mismatch. artifact=${meta.snapshotBlock} env=${EXPECTED_SNAPSHOT_BLOCK}`);
  process.exit(1);
}

// --- PARSE CSV ---
const rawLines = fs.readFileSync(CSV_PATH, "utf8").trim().split("\n");
if (rawLines.length < 2) { console.error("CSV is empty."); process.exit(1); }

const header = rawLines.shift();
const expectedHeader = "cycle,rank,address,balance,is_winner,amount_wei,amount_hype";
if (header !== expectedHeader) {
  console.error(`Unexpected CSV header.\n got:    ${header}\n expect: ${expectedHeader}`);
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

// --- VALIDATE CSV vs META ---
const csvValidations = [];
for (const r of rows) {
  if (r.cycle !== CYCLE_ID) csvValidations.push(`Row cycle "${r.cycle}" != "${CYCLE_ID}"`);
  if (!/^0x[0-9a-fA-F]{40}$/.test(r.address)) csvValidations.push(`Invalid address row ${r.rank}: ${r.address}`);
  if (r.amountWei < 0n) csvValidations.push(`Negative amount row ${r.rank}`);
}

// Must be exactly one winner
const winners = rows.filter(r => r.isWinner);
if (winners.length !== 1) {
  csvValidations.push(`Expected exactly 1 winner in CSV, found ${winners.length}`);
}

// Ranks unique and consecutive 1..N
const ranks = rows.map(r => r.rank).sort((a, b) => a - b);
for (let i = 0; i < ranks.length; i++) {
  if (ranks[i] !== i + 1) { csvValidations.push(`Ranks not consecutive starting at 1 (found ${ranks.join(",")})`); break; }
}

// No duplicate addresses
const seenAddresses = new Set();
for (const r of rows) {
  const key = r.address.toLowerCase();
  if (seenAddresses.has(key)) { csvValidations.push(`Duplicate address: ${r.address}`); }
  seenAddresses.add(key);
}

// CSV and JSON must agree (recipients and amounts)
if (!Array.isArray(meta.top20)) {
  csvValidations.push("meta.top20 missing");
} else {
  if (meta.top20.length !== rows.length) {
    csvValidations.push(`top20 length ${meta.top20.length} != CSV rows ${rows.length}`);
  } else {
    for (let i = 0; i < rows.length; i++) {
      const j = meta.top20[i];
      if (!j) { csvValidations.push(`meta.top20[${i}] missing`); continue; }
      if ((j.address || "").toLowerCase() !== rows[i].address.toLowerCase()) {
        csvValidations.push(`Row ${i}: address mismatch CSV=${rows[i].address} JSON=${j.address}`);
      }
      if (BigInt(j.amountWei) !== rows[i].amountWei) {
        csvValidations.push(`Row ${i}: amount mismatch CSV=${rows[i].amountWei} JSON=${j.amountWei}`);
      }
      if (Boolean(j.isWinner) !== Boolean(rows[i].isWinner)) {
        csvValidations.push(`Row ${i}: isWinner mismatch`);
      }
    }
  }
}

// Total cannot exceed pool
const csvTotalWei = rows.reduce((s, r) => s + r.amountWei, 0n);
const snapshotPoolWei = BigInt(meta.poolWei || "0");
if (snapshotPoolWei > 0n && csvTotalWei > snapshotPoolWei) {
  csvValidations.push(`CSV total ${csvTotalWei} > pool ${snapshotPoolWei}`);
}

// Jackpot wallet in meta must match the wallet the secret controls (checked later after wallet loads)
if (csvValidations.length > 0) {
  console.error("CSV/META validation failed:");
  for (const v of csvValidations) console.error(" - " + v);
  process.exit(1);
}

const payouts = rows.filter(r => r.amountWei > 0n);
if (payouts.length === 0) {
  console.log("No positive payouts. Nothing to do.");
  process.exit(0);
}

// --- LEDGER ---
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
  if (DRY_RUN) {
    console.log("[DRY RUN] Skipping ledger save.");
    return;
  }
  fs.writeFileSync(LEDGER_PATH, JSON.stringify(ledger, null, 2));
}

// --- MAIN ---
(async () => {
  const provider = new ethers.JsonRpcProvider(RPC_URL);
  const wallet = new ethers.Wallet(PRIVATE_KEY, provider);
  const walletAddress = await wallet.getAddress();

  if (meta.jackpotWallet && meta.jackpotWallet.toLowerCase() !== walletAddress.toLowerCase()) {
    console.error(`Jackpot wallet mismatch: meta=${meta.jackpotWallet} signer=${walletAddress}. Refusing.`);
    process.exit(1);
  }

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

  // --- ON-CHAIN RECONCILIATION (ethers v6 compatible) ---
  if (pending.length > 0) {
    console.log(`Reconciling ${pending.length} pending payouts against last ${RECONCILE_BLOCKS} blocks...`);
    const latestBlock = await provider.getBlockNumber();
    const fromBlock = Math.max(0, latestBlock - RECONCILE_BLOCKS);

    // Collect confirmed transactions FROM the jackpot wallet in the range
    // Each entry: { to, value, txHash, blockNumber }
    const confirmedSends = [];
    for (let b = fromBlock; b <= latestBlock; b++) {
      const blk = await provider.getBlock(b, true); // ethers v6: prefetch txs
      if (!blk || !blk.prefetchedTransactions) continue;
      for (const tx of blk.prefetchedTransactions) {
        if ((tx.from || "").toLowerCase() === walletAddress.toLowerCase()) {
          confirmedSends.push({
            to: (tx.to || "").toLowerCase(),
            value: tx.value,
            txHash: tx.hash,
            blockNumber: blk.number
          });
        }
      }
    }
    console.log(`Found ${confirmedSends.length} outgoing transactions in the last ${RECONCILE_BLOCKS} blocks.`);

    for (const p of pending) {
      const exact = confirmedSends.find(tx =>
        tx.to === p.address.toLowerCase() && tx.value === p.amountWei
      );
      if (exact) {
        // Double check the tx receipt confirms success
        const receipt = await provider.getTransactionReceipt(exact.txHash);
        if (receipt && receipt.status === 1) {
          console.log(`[reconcile] ${p.address} matched by confirmed tx ${exact.txHash} (${ethers.formatUnits(exact.value, 18)} HYPE). Recording.`);
          ledger[ledgerKey(CYCLE_ID, p.address)] = {
            rank: p.rank,
            address: p.address,
            amountWei: p.amountWei.toString(),
            amountHype: p.amountHype,
            txHash: exact.txHash,
            blockNumber: exact.blockNumber,
            reconciled: true,
            recordedAt: Date.now()
          };
          saveLedger();
        } else {
          console.warn(`[reconcile] tx ${exact.txHash} for ${p.address} has receipt status != 1; NOT marking paid.`);
        }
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
  let failed = 0;
  for (const p of remaining) {
    console.log(`\nSending ${p.amountHype} HYPE → rank ${p.rank} (${p.address})...`);
    try {
      const tx = await wallet.sendTransaction({ to: p.address, value: p.amountWei });
      console.log(`  tx: ${tx.hash}`);
      const receipt = await tx.wait();
      console.log(`  confirmed block ${receipt.blockNumber}, status ${receipt.status}`);

      if (receipt.status !== 1) {
        console.error(`  tx FAILED on chain. Not recording.`);
        failed++;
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
      failed++;
    }
  }

  console.log(`\nSent ${sent} / ${remaining.length}. Failed: ${failed}. Ledger updated.`);

  // --- EXIT CODE ---
  if (failed > 0) {
    console.error(`${failed} payouts failed. Rerun after fixing the cause.`);
    process.exit(1);
  }
  console.log("All payouts completed successfully.");
})().catch(e => { console.error(e); process.exit(1); });
