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
        
        row.innerHTML = `
            <div class="rank">${index + 1}</div>
            <div class="wallet">${shortWallet}</div>
            <div class="score">${formattedScore}</div>
            <div class="status yes">Yes</div>
        `;
        
        container.appendChild(row);
    });
}

// --- RE-WRITTEN WALLET SEARCH ENGINE ---
window.searchWallet = async function() {
    const input = document.getElementById('walletInput').value.trim().toLowerCase();
    const resultDiv = document.getElementById('walletResult');
    
    if (!input) {
        resultDiv.innerHTML = "Please enter a wallet address.";
        return;
    }

    resultDiv.innerHTML = "Searching blockchain...";

    try {
        // 1. Check if they are in our local top 100 list
        const localIndex = globalHolders.findIndex(h => h.address.toLowerCase() === input);
        
        let currentScore = 0;
        let rank = 0;

        if (localIndex !== -1) {
            // They are in the top 100
            rank = localIndex + 1;
            currentScore = globalHolders[localIndex].score;
        } else {
            // 2. If not, ping the API directly for their specific balance
            const posRes = await fetch(`${API_BASE}/tokens/${TOKEN_CONTRACT}/position/${input}`);
            
            if (posRes.ok) {
                const posData = await posRes.json();
                if (posData && posData.balance) {
                    currentScore = parseFloat(posData.balance) / 1e18;
                }
            }
            
            // If their score is 0, they don't hold the token
            if (currentScore <= 0) {
                resultDiv.innerHTML = `<span style="color: var(--red);">This wallet does not hold any $SQZ tokens.</span>`;
                return;
            }

            // Estimate their rank based on the 100th place holder
            if (globalHolders.length > 0) {
                const lowestHolderScore = globalHolders[globalHolders.length - 1].score;
                if (currentScore < lowestHolderScore) {
                    rank = "100+"; // They are outside the top 100
                } else {
                    rank = "~100"; // Edge case
                }
            }
        }

        // 3. Display the result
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
            html += `<div style="margin-top: 15px; padding: 10px; background: rgba(0,255,170,0.1); border: 1px solid var(--green); color: var(--green); text-align: center; font-weight: bold;">QUALIFIED</div>`;
        } else {
            html += `
                <div style="display: flex; justify-content: space-between; margin-bottom: 15px;">
                    <span style="color: var(--grey);">Points Needed:</span>
                    <strong style="color: var(--red);">${pointsNeeded.toLocaleString('en-US', { maximumFractionDigits: 0 })}</strong>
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
