const TOKEN_CONTRACT = "0x6d1523348ad84210ee51d08676618ff5dd2b2819"; // UNSEEN token
const API_BASE = "https://api.montramarkets.xyz/api";

const IGNORED_ADDRESSES = [
    TOKEN_CONTRACT.toLowerCase(),
    "0x0000000000000000000000000000000000000000",
    "0x000000000000000000000000000000000000dead"
];

async function fetchLeaderboard() {
    try {
        const url = `${API_BASE}/tokens/${TOKEN_CONTRACT}/holders?limit=50`;
        const response = await fetch(url);
        const data = await response.json();

        let validHolders = data.holders.map((holder) => {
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

        validHolders.sort((a, b) => b.balance - a.balance);
        const top20 = validHolders.slice(0, 20);

        if (top20.length > 0) {
            // Find the balance of Rank #20 (the last in the top 20 list)
            const cutoffScore = top20[top20.length - 1].balance;
            const formattedCutoff = cutoffScore.toLocaleString('en-US');
            
            // 1. Update the big number at the top
            const topCutoffElement = document.getElementById('cutoff');
            if (topCutoffElement) {
                topCutoffElement.innerText = formattedCutoff;
            }

            // 2. Update the number in the sidebar box
            const sidebarCutoffElement = document.querySelector('.cutoff-box .val');
            if (sidebarCutoffElement) {
                sidebarCutoffElement.innerText = formattedCutoff;
            }
        }

        renderLeaderboard(top20);

    } catch (error) {
        console.error("Error fetching leaderboard:", error);
    }
}

function renderLeaderboard(holders) {
    const container = document.querySelector('.holder-list');
    if (!container) return;
    
    container.innerHTML = ''; 

    holders.forEach((holder, index) => {
        const shortWallet = `${holder.address.slice(0, 6)}...${holder.address.slice(-4)}`;
        const formattedScore = holder.balance.toLocaleString('en-US');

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

fetchLeaderboard();
