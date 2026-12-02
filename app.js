const TOKEN_CONTRACT = "0x6d1523348ad84210ee51d08676618ff5dd2b2819"; // Change to your new token later
const API_BASE = "https://api.montramarkets.xyz/api";

const IGNORED_ADDRESSES = [
    TOKEN_CONTRACT.toLowerCase(),
    "0x0000000000000000000000000000000000000000",
    "0x000000000000000000000000000000000000dead"
];

// --- V1 SCORE ENGINE ---
// Right now, score is just the balance.
// Later, you can change this to: return holder.balance * holder.daysHeld;
function calculateScore(holder) {
    return holder.balance;
}

async function fetchDashboard() {
    try {
        // 1. Fetch Token Data (For Market Cap & Holder Count)
        const tokenRes = await fetch(`${API_BASE}/tokens/${TOKEN_CONTRACT}`);
        const tokenData = await tokenRes.json();
        
        // Update the Protocol Stats Strip
        if (tokenData) {
            // Find the stat items in HTML and update them
            const statItems = document.querySelectorAll('.stat-item p');
            if (statItems.length >= 4) {
                // Assuming order: Rounds, Total Paid, Total Burned, Active Wallets
                // We update the last one to be "Live Holders"
                statItems[3].innerText = tokenData.holders ? tokenData.holders.toLocaleString() : "0";
            }
        }

        // 2. Fetch Leaderboard Data
        const holdersRes = await fetch(`${API_BASE}/tokens/${TOKEN_CONTRACT}/holders?limit=100`);
        const holdersData = await holdersRes.json();

        // 3. Process Data
        let validHolders = holdersData.holders.map((holder) => {
            let readableBalance = 0;
            if (holder.balance && holder.balance.length > 18) {
                readableBalance = Number(holder.balance.slice(0, -18));
            }
            return {
                address: holder.address, 
                balance: readableBalance
            };
        }).filter(holder => {
            if (!holder.address) return false;
            return !IGNORED_ADDRESSES.includes(holder.address.toLowerCase());
        });

        // Apply the Score Engine
        validHolders.forEach(holder => {
            holder.score = calculateScore(holder);
        });

        // Sort by Score
        validHolders.sort((a, b) => b.score - a.score);
        
        const top20 = validHolders.slice(0, 20);
        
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

// --- INITIALIZATION & LOOP ---

// 1. Run immediately on page load
fetchDashboard();

// 2. Refresh every 60 seconds so the site stays "Live"
setInterval(fetchDashboard, 60000);
