// app.js — The Squeeze dashboard
// Reads live data from Montra API + Elysium RPC.
// Prize Pool = wallet balance + splitter owed(jackpot) + 80% of hook-side creatorClaimable.

const TOKEN_CONTRACT = "0x974975d570dc511f1f433eb86303f17ba1f52a64";
const API_BASE = "https://api.montramarkets.xyz/api";
const RPC_URL = "https://rpc.elysium.kinetiq.xyz";
const JACKPOT_WALLET = "0x4f8537271bdca3746312b165f7960dcf89e205ef";
const BURN_ADDRESS = "0x000000000000000000000000000000000000dEaD";

// Montra contracts (Elysium, chain 99901)
const LAUNCH_HOOK = "0x6b1216A40B65c83e9c9e18a562C446697B8cf8EC";
const LAUNCH_LENS = "0xb4c202910C40C3A83F6C55683460790AaEc487d4";

// SQZ deployment values
const SPLITTER = "0xdae081fa67979d4a84cf281b04854d9055f77c44";
const POOL_ID = "0xb39100642d0d6f6896db07793c56324acbaf1cf36c1de2863d385a9456756cdd";

const IGNORED_ADDRESSES = [
    TOKEN_CONTRACT.toLowerCase(),
    "0x0000000000000000000000000000000000000000",
    BURN_ADDRESS.toLowerCase()
];

// ---- tiny ABI encoding helpers (no ethers in browser) ----
function padAddress(addr) {
    return addr.toLowerCase().replace(/^0x/, "").padStart(64, "0");
}
function padBytes32(hex) {
    return hex.replace(/^0x/, "").padStart(64, "0");
}
function encodeCall(selector, ...args) {
    return selector + args.map(a => a.replace(/^0x/, "").padStart(64, "0")).join("");
}

// Corrected selectors:
// keccak256("owed(address)")[0:4]                     = 0xdf18e047
// keccak256("creatorClaimable(address,bytes32)")[0:4] = 0xe2a508af
const SEL_OWED = "0xdf18e047";
const SEL_CREATOR_CLAIMABLE = "0xe2a508af";

async function ethCall(to, data) {
    const res = await fetch(RPC_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            jsonrpc: "2.0",
            method: "eth_call",
            params: [{ to, data }, "latest"],
            id: 1
        })
    });
    const json = await res.json();
    if (json.error) {
        throw new Error(json.error.message || "eth_call failed");
    }
    if (typeof json.result !== "string" || !json.result.startsWith("0x")) {
        throw new Error("eth_call returned no valid result");
    }
    return BigInt(json.result);
}

async function ethGetBalance(address) {
    const res = await fetch(RPC_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            jsonrpc: "2.0",
            method: "eth_getBalance",
            params: [address, "latest"],
            id: 1
        })
    });
    const json = await res.json();
    if (json.error) {
        throw new Error(json.error.message || "eth_getBalance failed");
    }
    if (typeof json.result !== "string" || !json.result.startsWith("0x")) {
        throw new Error("eth_getBalance returned no valid result");
    }
    return BigInt(json.result);
}

function calculateScore(holder) {
    return holder.balance;
}

let globalHolders = [];

function renderLaunchPlaceholders() {
    const mcapEl = document.getElementById("marketCapValue");
    if (mcapEl) mcapEl.innerText = "Awaiting launch";

    const volEl = document.getElementById("volumeValue");
    if (volEl) volEl.innerText = "Awaiting launch";

    const holdersEl = document.getElementById("holdersValue");
    if (holdersEl) holdersEl.innerText = "Awaiting launch";

    const cutoffEl = document.getElementById("cutoff");
    if (cutoffEl) cutoffEl.innerText = "Awaiting launch";

    const sideCutoffEl = document.getElementById("sidebarCutoff");
    if (sideCutoffEl) sideCutoffEl.innerText = "Awaiting launch";

    const jackpotEl = document.getElementById("jackpot");
    if (jackpotEl) jackpotEl.innerText = "Awaiting launch";

    const container = document.querySelector('.holder-list');
    if (container) {
        container.innerHTML = '<div style="color: grey; padding: 20px;">Leaderboard awaiting launch.</div>';
    }
}

async function fetchDashboard() {
    if (!TOKEN_CONTRACT) {
        renderLaunchPlaceholders();
        return;
    }

    try {
        const tokenRes = await fetch(`${API_BASE}/tokens/${TOKEN_CONTRACT}`);
        const tokenData = await tokenRes.json();

        if (tokenData) {
            const mcap = tokenData.marketCapUsd ? Number(tokenData.marketCapUsd) : 0;
            const mcapEl = document.getElementById("marketCapValue");
            if (mcapEl) mcapEl.innerText = `$${mcap.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;

            const vol = tokenData.volume24hUsd ? Number(tokenData.volume24hUsd) : 0;
            const volEl = document.getElementById("volumeValue");
            if (volEl) volEl.innerText = `$${vol.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;

            const holdersCount = tokenData.holders ? Number(tokenData.holders) : 0;
            const holdersEl = document.getElementById("holdersValue");
            if (holdersEl) holdersEl.innerText = holdersCount.toLocaleString();
        }

        const holdersRes = await fetch(`${API_BASE}/tokens/${TOKEN_CONTRACT}/holders?limit=100`);
        const holdersData = await holdersRes.json();

        globalHolders = (holdersData.holders || []).map((holder) => {
            const raw = parseFloat(holder.balance);
            // Montra API returns human-readable token balance; handle wei fallback if huge integer string
            const readableBalance = raw > 1e12 ? raw / 1e18 : raw;
            return { address: holder.address, balance: readableBalance };
        }).filter(holder => {
            if (!holder.address) return false;
            return !IGNORED_ADDRESSES.includes(holder.address.toLowerCase());
        });

        globalHolders.forEach(holder => {
            holder.score = calculateScore(holder);
        });

        globalHolders.sort((a, b) => b.score - a.score);

        const top20 = globalHolders.slice(0, 20);

        renderLeaderboard(top20);

        if (top20.length > 0) {
            const cutoffScore = top20[top20.length - 1].score;
            const formattedCutoff = cutoffScore.toLocaleString('en-US', { maximumFractionDigits: 0 });

            const topCutoffEl = document.getElementById('cutoff');
            if (topCutoffEl) topCutoffEl.innerText = formattedCutoff;

            const sideCutoffEl = document.getElementById('sidebarCutoff');
            if (sideCutoffEl) sideCutoffEl.innerText = formattedCutoff;
        }

    } catch (error) {
        console.error("Error fetching dashboard data:", error);
    }
}

// Prize Pool = wallet balance + splitter owed(jackpot) + 80% * hook creatorClaimable
// Displays gross accumulated total (0.05 HYPE gas reserve is deducted at snapshot/payout time).
async function fetchJackpotBalance() {
    const jackpotEl = document.getElementById("jackpot");

    if (!TOKEN_CONTRACT || !SPLITTER || !POOL_ID) {
        if (jackpotEl) jackpotEl.innerText = "Awaiting launch";
        return;
    }

    try {
        const walletWei = await ethGetBalance(JACKPOT_WALLET);

        let owedWei = 0n;
        let claimableWei = 0n;

        try {
            owedWei = await ethCall(SPLITTER, encodeCall(SEL_OWED, padAddress(JACKPOT_WALLET)));
        } catch (e) {
            throw new Error(`owed() read failed: ${e.message}`);
        }

        try {
            claimableWei = await ethCall(
                LAUNCH_LENS,
                encodeCall(SEL_CREATOR_CLAIMABLE, padAddress(LAUNCH_HOOK), padBytes32(POOL_ID))
            );
        } catch (e) {
            throw new Error(`creatorClaimable() read failed: ${e.message}`);
        }

        const futureJackpotWei = (claimableWei * 80n) / 100n;
        const totalWei = walletWei + owedWei + futureJackpotWei;
        const totalHype = Number(totalWei) / 1e18;

        if (jackpotEl) {
            jackpotEl.innerText =
                `${totalHype.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 })} HYPE`;
        }
    } catch (error) {
        console.error("Error fetching jackpot balance:", error);
        if (jackpotEl) jackpotEl.innerText = "Prize pool temporarily unavailable";
    }
}

async function fetchBurnedAmount() {
    if (!TOKEN_CONTRACT) return;

    try {
        const response = await fetch(RPC_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                jsonrpc: "2.0",
                method: "eth_call",
                params: [{
                    to: TOKEN_CONTRACT,
                    data: "0x70a08231" + "000000000000000000000000" + BURN_ADDRESS.substring(2)
                }, "latest"],
                id: 1
            })
        });

        const data = await response.json();
        if (data.error) throw new Error(data.error.message || "eth_call failed");
        if (typeof data.result !== "string" || !data.result.startsWith("0x")) {
            throw new Error("burned balance returned no valid result");
        }

        const burnedWei = BigInt(data.result);
        const burnedTokens = Number(burnedWei / 1000000000000000000n);

        let formattedBurned = burnedTokens.toString();
        if (burnedTokens > 1000000) {
            formattedBurned = (burnedTokens / 1000000).toFixed(1) + "M";
        } else if (burnedTokens > 1000) {
            formattedBurned = (burnedTokens / 1000).toFixed(1) + "K";
        }

        const burnedEl = document.getElementById("burnedValue");
        if (burnedEl) burnedEl.innerText = formattedBurned;
    } catch (error) {
        console.error("Error fetching burned amount:", error);
    }
}

function renderLeaderboard(holders) {
    const container = document.querySelector('.holder-list');
    if (!container) return;

    container.innerHTML = '';

    if (holders.length === 0) {
        container.innerHTML = '<div style="color: grey; padding: 20px;">No qualified holders found yet.</div>';
        return;
    }

    holders.forEach((holder, index) => {
        const shortWallet = `${holder.address.slice(0, 6)}...${holder.address.slice(-4)}`;
        const formattedScore = holder.score.toLocaleString('en-US', { maximumFractionDigits: 0 });

        const row = document.createElement('div');
        row.className = `holder-item qualified`;

        row.innerHTML = `
            <div class="rank">${index + 1}</div>
            <div class="wallet">${shortWallet}</div>
            <div class="score">${formattedScore}</div>
        `;

        container.appendChild(row);
    });
}

window.searchWallet = async function() {
    const input = document.getElementById('walletInput').value.trim().toLowerCase();
    const resultDiv = document.getElementById('walletResult');

    if (!input) {
        resultDiv.innerHTML = "Please enter a wallet address.";
        return;
    }

    if (!TOKEN_CONTRACT) {
        resultDiv.innerHTML = `<span style="color: var(--grey);">Leaderboard awaiting launch.</span>`;
        return;
    }

    resultDiv.innerHTML = "Searching blockchain...";

    try {
        const localIndex = globalHolders.findIndex(h => h.address.toLowerCase() === input);

        let currentScore = 0;
        let rank = 0;

        if (localIndex !== -1) {
            rank = localIndex + 1;
            currentScore = globalHolders[localIndex].score;
        } else {
            const posRes = await fetch(`${API_BASE}/tokens/${TOKEN_CONTRACT}/position/${input}`);

            if (posRes.ok) {
                const posData = await posRes.json();
                if (posData && posData.balance) {
                    const raw = parseFloat(posData.balance);
                    currentScore = raw > 1e12 ? raw / 1e18 : raw;
                }
            }

            if (currentScore <= 0) {
                resultDiv.innerHTML = `<span style="color: var(--red);">This wallet does not hold any $SQZ tokens.</span>`;
                return;
            }

            if (globalHolders.length > 0) {
                const lowestHolderScore = globalHolders[globalHolders.length - 1].score;
                rank = (currentScore < lowestHolderScore) ? "Outside Top 100" : "Near Top 100";
            }
        }

        const cutoff = (globalHolders.length >= 20) ? globalHolders[19].score : 0;
        const pointsNeeded = Math.max(0, cutoff - currentScore);
        const isQualified = (typeof rank === "number" && rank <= 20);

        let html = `
            <div style="display: flex; justify-content: space-between; margin-bottom: 10px;">
                <span style="color: var(--grey);">Rank:</span>
                <strong style="color: var(--white);">${typeof rank === 'number' ? '#' + rank : rank}</strong>
            </div>
            <div style="display: flex; justify-content: space-between; margin-bottom: 10px;">
                <span style="color: var(--grey);">Your Score:</span>
                <strong style="color: var(--green);">${currentScore.toLocaleString('en-US', { maximumFractionDigits: 0 })}</strong>
            </div>
            <div style="display: flex; justify-content: space-between; margin-bottom: 15px;">
                <span style="color: var(--grey);">Threshold:</span>
                <strong style="color: var(--grey);">${cutoff.toLocaleString('en-US', { maximumFractionDigits: 0 })}</strong>
            </div>
        `;

        if (isQualified) {
            html += `<div style="padding: 10px; background: rgba(0,255,170,0.1); border: 1px solid var(--green); color: var(--green); text-align: center; font-weight: bold;">QUALIFIED</div>`;
        } else {
            html += `
                <div style="display: flex; justify-content: space-between; margin-bottom: 15px;">
                    <span style="color: var(--grey);">You Need:</span>
                    <strong style="color: var(--red);">${pointsNeeded.toLocaleString('en-US', { maximumFractionDigits: 0 })} more</strong>
                </div>
                <div style="padding: 10px; background: rgba(255,51,102,0.1); border: 1px solid var(--red); color: var(--red); text-align: center; font-weight: bold;">NOT QUALIFIED</div>
            `;
        }

        resultDiv.innerHTML = html;

    } catch (error) {
        console.error("Search error:", error);
        resultDiv.innerHTML = `<span style="color: var(--red);">Error checking wallet. Please try again.</span>`;
    }
};

fetchDashboard();
fetchJackpotBalance();
fetchBurnedAmount();
setInterval(() => {
    fetchDashboard();
    fetchJackpotBalance();
    fetchBurnedAmount();
}, 60000);
