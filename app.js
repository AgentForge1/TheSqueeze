const TOKEN_CONTRACT = "0x6d1523348ad84210ee51d08676618ff5dd2b2819"; // UNSEEN token
const API_BASE = "https://api.montramarkets.xyz/api";

const IGNORED_ADDRESSES = [
    TOKEN_CONTRACT.toLowerCase(),
    "0x0000000000000000000000000000000000000000",
    "0x000000000000000000000000000000000000dead"
];

async function fetchLeaderboard() {
    console.log("Starting fetch...");
    try {
        const url = `${API_BASE}/tokens/${TOKEN_CONTRACT}/holders?limit=50`;
        const response = await fetch(url);
        
        if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
        
        const data = await response.json();
        console.log("Raw Data from API:", data); // This will show us exactly what the API returns

        let validHolders = data.holders.map((holder) => {
            // Safely convert massive 18-decimal string to readable number
            let readableBalance = 0;
            if (holder.balance && holder.balance.length > 18) {
                readableBalance = Number(holder.balance.slice(0, -18));
            } else {
                readableBalance = 0;
            }
            
            return {
                // WE CHANGED THIS FROM holder.wallet TO holder.address
                address: holder.address, 
                balance: readableBalance
            };
        }).filter(holder => {
            // If address is missing, filter it out to prevent crashes
            if (!holder.address) return false;
            return !IGNORED_ADDRESSES.includes(holder.address.toLowerCase());
        });

        // Sort highest to lowest
        validHolders.sort((a, b) => b.balance - a.balance);

        // Keep Top 20
        const top20 = validHolders.slice(0, 20);

        // Render
        renderLeaderboard(top20);

    } catch (error) {
        console.error("Error fetching leaderboard:", error);
        document.querySelector('.holder-list').innerHTML = `
            <div style="color: var(--red); padding: 20px;">
                Failed to load data. Check the browser console (F12) for details.
            </div>
        `;
    }
}

function renderLeaderboard(holders) {
    const container = document.querySelector('.holder-list');
    container.innerHTML = ''; 

    if (holders.length === 0) {
        container.innerHTML = '<div style="color: grey; padding: 20px;">No holders found yet.</div>';
        return;
    }

    holders.forEach((holder, index) => {
        // WE CHANGED THIS TO holder.address
        const shortWallet = `${holder.address.slice(0, 6)}...${holder.address.slice(-4)}`;
        
        const formattedScore = holder.balance.toLocaleString('en-US', {
            minimumFractionDigits: 0,
            maximumFractionDigits: 0
        });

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
