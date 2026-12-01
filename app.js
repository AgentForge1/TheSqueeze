const TOKEN_CONTRACT = "0x6d1523348ad84210ee51d08676618ff5dd2b2819"; // Change to your new token later
const API_BASE = "https://api.montramarkets.xyz/api";

const IGNORED_ADDRESSES = [
    TOKEN_CONTRACT.toLowerCase(),
    "0x0000000000000000000000000000000000000000",
    "0x000000000000000000000000000000000000dead"
];

async function fetchLeaderboard() {
    try {
        // Fetch top 100 holders so we have enough after filtering
        const url = `${API_BASE}/tokens/${TOKEN_CONTRACT}/holders?limit=100`; 
        const response = await fetch(url);
        
        if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
        
        const data = await response.json();

        // 1. Map, format decimals, and filter ignored addresses
        let validHolders = data.holders.map((holder) => {
            let readableBalance = 0;
            // Safely convert massive 18-decimal string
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

        // 2. Sort highest to lowest
        validHolders.sort((a, b) => b.balance - a.balance);
        
        // 3. Keep only the Top 20
        const top20 = validHolders.slice(0, 20);
        
        // 4. Render the list to the HTML
        renderLeaderboard(top20);

        // 5. Update the Cutoff numbers on the page
        if (top20.length > 0) {
            const cutoffScore = top20[top20.length - 1].balance; // The balance of Rank #20
            const formattedCutoff = cutoffScore.toLocaleString('en-US');
            
            // Update big green box
            const topCutoffEl = document.getElementById('cutoff');
            if (topCutoffEl) topCutoffEl.innerText = formattedCutoff;

            // Update sidebar green box
            const sideCutoffEl = document.getElementById('sidebarCutoff');
            if (sideCutoffEl) sideCutoffEl.innerText = formattedCutoff;
        }

    } catch (error) {
        console.error("Error fetching leaderboard:", error);
        const container = document.querySelector('.holder-list');
        if (container) {
            container.innerHTML = `<div style="color: var(--red); padding: 20px;">Failed to load live data. Check console.</div>`;
        }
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
        const formattedScore = holder.balance.toLocaleString('en-US');

        const row = document.createElement('div');
        // All items in this list are Top 20, so they are all "qualified"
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

// Run the engine
fetchLeaderboard();
