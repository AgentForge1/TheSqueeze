const TOKEN_CONTRACT = "0x6d1523348ad84210ee51d08676618ff5dd2b2819"; // Change to your new token later
const API_BASE = "https://api.montramarkets.xyz/api";

const IGNORED_ADDRESSES = [
    TOKEN_CONTRACT.toLowerCase(),
    "0x0000000000000000000000000000000000000000",
    "0x000000000000000000000000000000000000dead"
];

// --- V1 SCORE ENGINE ---
function calculateScore(holder) {
    return holder.balance;
}

let globalHolders = []; 

async function fetchDashboard() {
    try {
        // 1. Fetch Token Data (Market Cap, Volume, Holders)
        const tokenRes = await fetch(`${API_BASE}/tokens/${TOKEN_CONTRACT}`);
        const tokenData = await tokenRes.json();
        
        if (tokenData) {
            // Update the 4 stat boxes at the top
            const statItems = document.querySelectorAll('.stat-item p');
            if (statItems.length >= 4) {
                // 1. Market Cap
                const mcap = tokenData.marketCapUsd ? Number(tokenData.marketCapUsd) : 0;
                statItems[0].innerText = `$${mcap.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
                
                // 2. 24h Volume
                const vol = tokenData.volume24hUsd ? Number(tokenData.volume24hUsd) : 0;
                statItems[1].innerText = `$${vol.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
                
                // 3. Live Holders
                statItems[2].innerText = tokenData.holders ? tokenData.holders.toLocaleString() : "0";

                // 4. Total Burned (Placeholder for now, as API doesn't easily expose it yet)
                statItems[3].innerText = "14.3M"; 
            }
        }

        // 2. Fetch Leaderboard Data
        const holdersRes = await fetch(`${API_BASE}/tokens/${TOKEN_CONTRACT}/holders?limit=100`);
        const holdersData = await holdersRes.json();

        // 3. Process Data
        globalHolders = holdersData.holders.map((holder) => {
            const readableBalance = parseFloat(holder.balance) / 1e18;
            return {
                address: holder.address, 
                balance: readableBalance
            };
        }).filter(holder => {
            if (!holder.address) return false;
            return !IGNORED_ADDRESSES.includes(holder.address.toLowerCase());
        });

        // Apply Score Engine
        globalHolders.forEach(holder => {
            holder.score = calculateScore(holder);
        });

        // Sort by Score
        globalHolders.sort((a, b) => b.score - a.score);
        
        const top20 = globalHolders.slice(0, 20);
        
        // 4. Render Leaderboard
        renderLeaderboard(top20);

        // 5. Update Cutoff Numbers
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
        
        row.innerHTML = `
            <div class="rank">${index + 1}</div>
            <div class="wallet">${shortWallet}</div>
            <div class="score">${formattedScore}</div>
            <div class="status yes">Yes</div>
            <div class="movement up">↑</div>
        `;
        
        container.appendChild(row);
    });
}

// --- WALLET SEARCH ENGINE ---
window.searchWallet = function() {
    const input = document.getElementById('walletInput').value.trim().toLowerCase();
    const resultDiv = document.getElementById('walletResult');
    
    if (!input) {
        resultDiv.innerHTML = "Please enter a wallet address.";
        return;
    }

    resultDiv.innerHTML = "Searching...";

    const walletIndex = globalHolders.findIndex(h => h.address.toLowerCase() === input);

    if (walletIndex === -1) {
        resultDiv.innerHTML = `<span style="color: var(--red);">Wallet not found in top 100. Buy more tokens to rank up!</span>`;
        return;
    }

    const wallet = globalHolders[walletIndex];
    const rank = walletIndex + 1;
    const currentScore = wallet.score;
    
    let pointsNeeded = 0;
    if (rank > 20 && globalHolders.length >= 20) {
        const cutoff = globalHolders[19].score;
        pointsNeeded = cutoff - currentScore;
    }

    let html = `
        <div style="display: flex; justify-content: space-between; margin-bottom: 10px;">
            <span style="color: var(--grey);">Your Rank:</span>
            <strong style="color: var(--white);">#${rank}</strong>
        </div>
        <div style="display: flex; justify-content: space-between; margin-bottom: 10px;">
            <span style="color: var(--grey);">Current Score:</span>
            <strong style="color: var(--green);">${currentScore.toLocaleString('en-US', { maximumFractionDigits: 0 })}</strong>
        </div>
    `;

    if (rank <= 20) {
        html += `
            <div style="margin-top: 15px; padding: 10px; background: rgba(0,255,170,0.1); border: 1px solid var(--green); color: var(--green); text-align: center; font-weight: bold;">
                QUALIFIED
            </div>
        `;
    } else {
        html += `
            <div style="display: flex; justify-content: space-between; margin-bottom: 15px;">
                <span style="color: var(--grey);">Points Needed:</span>
                <strong style="color: var(--red);">${pointsNeeded.toLocaleString('en-US', { maximumFractionDigits: 0 })}</strong>
            </div>
            <div style="padding: 10px; background: rgba(255,51,102,0.1); border: 1px solid var(--red); color: var(--red); text-align: center; font-weight: bold;">
                NOT QUALIFIED
            </div>
        `;
    }

    resultDiv.innerHTML = html;
};

// --- INITIALIZATION ---
fetchDashboard();
setInterval(fetchDashboard, 60000);
