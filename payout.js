const { ethers } = require("ethers");
const fs = require("fs");

// --- ENV ---
const RPC_URL = process.env.RPC_URL;
const PRIVATE_KEY = process.env.JACKPOT_PRIVATE_KEY;
const CYCLE_ID = process.env.CYCLE_ID || "genesis";
const EXPECTED_SNAPSHOT_BLOCK = process.env.EXPECTED_SNAPSHOT_BLOCK
  ? parseInt(process.env.EXPECTED_SNAPSHOT_BLOCK, 10)
  : null;
const EXPECTED_END_TIME_ISO = process.env.EXPECTED_END_TIME_ISO || null;
const DRY_RUN = (process.env.DRY_RUN || "false").toLowerCase() === "true";

// --- CONSTANTS ---
const CSV_PATH = "cycle-results.csv";
const META_PATH = "cycle-results.json";
const LEDGER_PATH = "payout-ledger.json";
const CONFIRMATION_TIMEOUT_MS = 90_000; // max wait per tx before treating as "still pending"

// --- ENV CHECKS ---
if (!RPC_URL) { console.error("Missing RPC_URL"); process.exit(1); }
if (!PRIVATE_KEY) { console.error("Missing JACKPOT_PRIVATE_KEY"); process.exit(1); }
if (!fs.existsSync(CSV_PATH)) { console.error(`Missing ${CSV_PATH}`); process.exit(1); }
if (!fs.existsSync(META_PATH)) { console.error(`Missing ${META_PATH}`); process.exit(1); }

// --- LOAD META ---
const meta = JSON.parse(fs.readFileSync(META_PATH, "utf8"));

// Dry-run rules:
//  - real payout (DRY_RUN=false) NEVER accepts a dry-run snapshot
//  - dry-run payout (DRY_RUN=true) MAY accept a dry-run snapshot (for rehearsal)
if (!DRY_RUN && meta.dryRun === true) {
  console.error("Refusing to pay: snapshot metadata says dryRun=true and DRY_RUN=false.");
  process.exit(1);
}
if (meta.cycleId !== CYCLE_ID) {
  console.error(`Cycle mismatch. artifact=${meta.cycleId} env=${CYCLE_ID}`);
  process.exit(1);
}
if (EXPECTED_SNAPSHOT_BLOCK !== null && meta.snapshotBlock !== EXPECTED_SNAPSHOT_BLOCK) {
  console.error(`snapshotBlock mismatch. artifact=${meta.snapshotBlock} env=${EXPECTED_SNAPSHOT_BLOCK}`);
  process.exit(1);
}
if (EXPECTED_END_TIME_ISO && meta.endTimeIso !== EXPECTED_END_TIME_ISO) {
  console.error(`endTimeIso mismatch. artifact=${meta.endTimeIso} env=${EXPECTED_END_TIME_ISO}`);
  process.exit(1);
}

// --- JACKPOT ACCOUNTING CONSISTENCY ---
if (meta.jackpotComponents) {
  const totalFromParts =
    BigInt(meta.jackpotComponents.walletWei || "0") +
    BigInt(meta.jackpotComponents.owedWei || "0") +
    BigInt(meta.jackpotComponents.futureJackpotWei || "0");

  if (totalFromParts !== BigInt(meta.jackpotComponents.totalWei || "0")) {
    console.error(
      `jackpotComponents internal mismatch: parts=${totalFromParts} total=${meta.jackpotComponents.totalWei}. Refusing.`
    );
    process.exit(1);
  }

  const reserveWei = BigInt(Math.floor(0.05 * 1e18));
  const expectedPool = totalFromParts > reserveWei ? totalFromParts - reserveWei : 0n;

  if (expectedPool !== BigInt(meta.poolWei || "0")) {
    console.error(
      `poolWei mismatch: expected ${expectedPool}, got ${meta.poolWei}. Refusing.`
    );
    process.exit(1);
  }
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
  if (parts.length !== 7) { console.error(`Row ${i + 2} has ${parts.length} columns, expected 7.`); process.exit(1); }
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

const winners = rows.filter(r => r.isWinner);
if (winners.length !== 1) csvValidations.push(`Expected exactly 1 winner, found ${winners.length}`);

const ranks = rows.map(r => r.rank).sort((a, b) => a - b);
for (let i = 0; i < ranks.length; i++) {
  if (ranks[i] !== i + 1) { csvValidations.push(`Ranks not consecutive from 1`); break; }
}

const seenAddresses = new Set();
for (const r of rows) {
  const key = r.address.toLowerCase();
  if (seenAddresses.has(key)) csvValidations.push(`Duplicate address: ${r.address}`);
  seenAddresses.add(key);
}

if (!Array.isArray(meta.top20)) {
  csvValidations.push("meta.top20 missing");
} else if (meta.top20.length !== rows.length) {
  csvValidations.push(`top20 length ${meta.top20.length} != CSV rows ${rows.length}`);
} else {
  for (let i = 0; i < rows.length; i++) {
    const j = meta.top20[i];
    if (!j) { csvValidations.push(`meta.top20[${i}] missing`); continue; }
    if ((j.address || "").toLowerCase() !== rows[i].address.toLowerCase()) {
      csvValidations.push(`Row ${i}: address mismatch`);
    }
    if (BigInt(j.amountWei) !== rows[i].amountWei) {
      csvValidations.push(`Row ${i}: amount mismatch`);
    }
    if (Boolean(j.isWinner) !== Boolean(rows[i].isWinner)) {
      csvValidations.push(`Row ${i}: isWinner mismatch`);
    }
  }
}

const csvTotalWei = rows.reduce((s, r) => s + r.amountWei, 0n);
const snapshotPoolWei = BigInt(meta.poolWei || "0");
if (snapshotPoolWei > 0n && csvTotalWei > snapshotPoolWei) {
  csvValidations.push(`CSV total ${csvTotalWei} > pool ${snapshotPoolWei}`);
}

if (csvValidations.length > 0) {
  console.error("CSV/META validation failed:");
  for (const v of csvValidations) console.error(" - " + v);
  process.exit(1);
}

const payouts = rows.filter(r => r.amountWei > 0n);
if (payouts.length === 0) { console.log("No positive payouts. Nothing to do."); process.exit(0); }

// --- LEDGER: strict parse ---
function ledgerKey(cycleId, address) {
  return `${cycleId}:${address.toLowerCase()}`;
}

let ledger = {};
if (fs.existsSync(LEDGER_PATH)) {
  try {
    ledger = JSON.parse(fs.readFileSync(LEDGER_PATH, "utf8"));
    if (typeof ledger !== "object" || ledger === null) throw new Error("ledger is not an object");
    console.log(`Loaded ledger with ${Object.keys(ledger).length} entries.`);
  } catch (e) {
    console.error(`REFUSING: payout-ledger.json exists but cannot be parsed: ${e.message}`);
    process.exit(1);
  }
}

function saveLedger() {
  if (DRY_RUN) return;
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

  // --- Pending payouts: reconcile any broadcast-but-unconfirmed ledger entries ---
  const pending = [];
  const stillPending = []; // broadcast but not yet confirmed
  for (const p of payouts) {
    const key = ledgerKey(CYCLE_ID, p.address);
    const rec = ledger[key];

    if (rec) {
      if (rec.blockNumber) {
        console.log(`[skip] ${p.address} already confirmed for ${CYCLE_ID} in block ${rec.blockNumber}: ${rec.txHash}`);
        continue;
      }
      if (!rec.txHash) {
        console.error(`[ledger] ${p.address} has entry without txHash. Corrupted ledger entry. Refusing to continue.`);
        process.exit(1);
      }
      console.log(`[ledger] ${p.address} broadcast tx ${rec.txHash}, checking chain...`);
      const receipt = await provider.getTransactionReceipt(rec.txHash);
      if (receipt && receipt.status === 1) {
        ledger[key].blockNumber = receipt.blockNumber;
        ledger[key].confirmedAt = Date.now();
        saveLedger();
        console.log(`[ledger] ${p.address} now confirmed in block ${receipt.blockNumber}.`);
        continue;
      }
      if (receipt && receipt.status === 0) {
        console.log(`[ledger] ${p.address} tx reverted. Clearing entry for retry.`);
        delete ledger[key];
        saveLedger();
        pending.push(p);
        continue;
      }
      console.log(`[ledger] ${p.address} tx still pending. Will not re-send.`);
      stillPending.push(p);
      continue;
    }

    pending.push(p);
  }

  if (stillPending.length > 0) {
    console.error(`\n${stillPending.length} payouts have broadcast-but-unconfirmed transactions:`);
    for (const p of stillPending) {
      console.error(`  ${p.address} tx=${ledger[ledgerKey(CYCLE_ID, p.address)].txHash}`);
    }
    console.error("These are NOT re-sent (to avoid double payment). Resolve them on-chain or by re-running once confirmed/reverted.");
    if (!DRY_RUN) {
      console.error("Exiting with failure status: payout run is INCOMPLETE.");
      process.exit(1);
    }
  }

  console.log(`Pending payouts to send: ${pending.length}`);

  // --- GAS-AWARE BALANCE CHECK ---
  const totalNeededWei = pending.reduce((s, p) => s + p.amountWei, 0n);
  const feeData = await provider.getFeeData();
  const gasPrice = feeData.gasPrice ?? feeData.maxFeePerGas ?? 1_000_000_000n;
  const gasPerTx = 21_000n;
  const gasHeadroomWei = gasPrice * gasPerTx * BigInt(pending.length) * 2n;
  const totalRequiredWei = totalNeededWei + gasHeadroomWei;

  console.log(`Total payout:  ${ethers.formatUnits(totalNeededWei, 18)} HYPE`);
  console.log(`Gas headroom:  ${ethers.formatUnits(gasHeadroomWei, 18)} HYPE`);
  console.log(`Required:      ${ethers.formatUnits(totalRequiredWei, 18)} HYPE`);
  console.log(`Available:     ${ethers.formatUnits(balanceWei, 18)} HYPE`);

  if (!DRY_RUN && balanceWei < totalRequiredWei) {
    console.error("Insufficient balance in jackpot wallet.");
    process.exit(1);
  }

  if (DRY_RUN) {
    console.log("\n[DRY RUN] Not sending transactions. Would send:");
    for (const p of pending) {
      console.log(`  rank ${p.rank} → ${p.address} : ${p.amountHype} HYPE`);
    }
    return;
  }

  // --- SEND ---
  let confirmed = 0;
  let failed = 0;
  let pendingAfterRun = 0;
  for (const p of pending) {
    const key = ledgerKey(CYCLE_ID, p.address);
    console.log(`\nSending ${p.amountHype} HYPE → rank ${p.rank} (${p.address})...`);
    try {
      const tx = await wallet.sendTransaction({ to: p.address, value: p.amountWei });
      console.log(`  broadcast: ${tx.hash}`);

      ledger[key] = {
        rank: p.rank,
        address: p.address,
        amountWei: p.amountWei.toString(),
        amountHype: p.amountHype,
        txHash: tx.hash,
        blockNumber: null,
        broadcastAt: Date.now()
      };
      saveLedger();

      const receipt = await Promise.race([
        tx.wait(),
        new Promise(res => setTimeout(() => res("TIMEOUT"), CONFIRMATION_TIMEOUT_MS))
      ]);

      if (receipt === "TIMEOUT") {
        console.error(`  CONFIRMATION TIMEOUT after ${CONFIRMATION_TIMEOUT_MS}ms. tx=${tx.hash}. Leaving broadcast record; a rerun will verify.`);
        pendingAfterRun++;
        continue;
      }

      console.log(`  confirmed block ${receipt.blockNumber}, status ${receipt.status}`);
      if (receipt.status !== 1) {
        console.error(`  tx REVERTED. Clearing broadcast record so it can be retried.`);
        delete ledger[key];
        saveLedger();
        failed++;
        continue;
      }
      ledger[key].blockNumber = receipt.blockNumber;
      ledger[key].confirmedAt = Date.now();
      saveLedger();
      confirmed++;
    } catch (e) {
      console.error(`  send error: ${e.message}`);
      failed++;
    }
  }

  console.log(`\nConfirmed: ${confirmed} / ${pending.length}. Failed: ${failed}. Still pending: ${pendingAfterRun}.`);

  if (stillPending.length > 0 || pendingAfterRun > 0 || failed > 0) {
    console.error("\nPayout run INCOMPLETE:");
    if (stillPending.length > 0) console.error(`  ${stillPending.length} pre-existing unconfirmed transactions`);
    if (pendingAfterRun > 0) console.error(`  ${pendingAfterRun} new transactions timed out waiting for confirmation`);
    if (failed > 0) console.error(`  ${failed} transactions failed or errored`);
    console.error("Rerun after confirming or resolving. Do NOT double-send.");
    process.exit(1);
  }

  console.log("All payouts confirmed.");
})().catch(e => { console.error(e); process.exit(1); });
