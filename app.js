const TOKEN_CONTRACT = "0x6d1523348ad84210ee51d08676618ff5dd2b2819"; 
const API_BASE = "https://api.montramarkets.xyz/api";

const IGNORED_ADDRESSES = [
    TOKEN_CONTRACT.toLowerCase(),
    "0x0000000000000000000000000000000000000000",
    "0x000000000000000000000000000000000000dead"
];

function calculateScore(holder) {
    return holder.balance;
}

let globalHolders = []; 

async function fetchDashboard() {
    try {
        const tokenRes = await fetch(`${API_BASE}/tokens/${TOKEN_CONTRACT}`);
        const tokenData = await tokenRes.json();
        
        if (tokenData) {
            const mcap = tokenData.marketCapUsd ? Number(tokenData.marketCapUsd) : 0;
            document.getElementById("marketCapValue").innerText = `$${mcap.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
            
            const vol = tokenData.volume24hUsd ? Number(tokenData.volume24hUsd) : 0;
            document.getElementById("volumeValue").innerText = `$${vol.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
            
            const holdersCount = tokenData.holders ? Number(tokenData.holders) : 0;
            document.getElementById("holdersValue").innerText = holdersCount.toLocaleString();
            
            document.getElementById("burnedValue").innerText = "14.3M"; 
        }

        const holdersRes = await fetch(`${API_BASE}/tokens/${TOKEN_CONTRACT}/holders?limit=100`);
        const holdersData = await holdersRes.json();

        globalHolders = holdersData.holders.map((holder) => {
            const readableBalance = parseFloat(holder.balance) / 1e18;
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
        
        // Removed the "Yes" status column as it's redundant
        row.innerHTML = `
            <div class="rank">${index + 1}</div>
            <div class="wallet">${shortWallet}</div>
            <div class="score">${formattedScore}</div>
        `;
        
        container.appendChild(row);
    });
}

// --- FIXED WALLET SEARCH ENGINE ---
window.searchWallet = async function() {
    const input = document.getElementById('walletInput').value.trim().toLowerCase();
    const resultDiv = document.getElementById('walletResult');
    
    if (!input) {
        resultDiv.innerHTML = "Please enter a wallet address.";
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
            // Direct API call for wallets outside top 100
            const posRes = await fetch(`${API_BASE}/tokens/${TOKEN_CONTRACT}/position/${input}`);
            
            if (posRes.ok) {
                const posData = await posRes.json();
                if (posData && posData.balance) {
                    currentScore = parseFloat(posData.balance) / 1e18;
                }
            }
            
            if (currentScore <= 0) {
                resultDiv.innerHTML = `<span style="color: var(--red);">This wallet does not hold any $SQZ tokens.</span>`;
                return;
            }

            // Calculate estimated rank (string format to prevent math errors)
            if (globalHolders.length > 0) {
                const lowestHolderScore = globalHolders[globalHolders.length - 1].score;
                rank = (currentScore < lowestHolderScore) ? "100+" : "~100";
            }
        }

        // Calculate points needed safely (never negative)
        const cutoff = (globalHolders.length >= 20) ? globalHolders[19].score : 0;
        const pointsNeeded = Math.max(0, cutoff - currentScore);

        // Determine if qualified using a boolean, not string math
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
setInterval(fetchDashboard, 60000);
