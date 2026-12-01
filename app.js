const TOKEN_CONTRACT = "0x6d1523348ad84210ee51d08676618ff5dd2b2819"; // UNSEEN token
const API_BASE = "https://api.montramarkets.xyz/api";

// A list of addresses we NEVER want to show on the leaderboard
const IGNORED_ADDRESSES = [
    TOKEN_CONTRACT.toLowerCase(),
    "0x0000000000000000000000000000000000000000", // Null address
    "0x000000000000000000000000000000000000dead", // Burn address
    // You will need to find the actual liquidity pool address later and add it here
];

async function fetchLeaderboard() {
    try {
        // Fetch more than 20 because we will filter some out
        const response = await fetch(`${API_BASE}/tokens/${TOKEN_CONTRACT}/holders?limit=50`);
        const data = await response.json();

        // 1. Process and Filter the data
        let validHolders = data.holders.map((holder) => {
            // Convert raw string to a readable number
            const rawBalance = BigInt(holder.balance);
            const readableBalance = Number(rawBalance) / 1e18;
            
            return {
                wallet: holder.wallet,
                balance: readableBalance
            };
        }).filter(holder => {
            // Filter out ignored addresses
            return !IGNORED_ADDRESSES.includes(holder.wallet.toLowerCase());
        });

        // 2. Sort by balance (highest first)
        validHolders.sort((a, b) => b.balance - a.balance);

        // 3. Slice to Top 20
        const top20 = validHolders.slice(0, 20);

        // 4. Render it
        renderLeaderboard(top20);

    } catch (error) {
        console.error("Error fetching leaderboard:", error);
    }
}

function renderLeaderboard(holders) {
    const container = document.querySelector('.holder-list');
    container.innerHTML = ''; 

    if (holders.length === 0) {
        container.innerHTML = '<div style="color: grey; padding: 20px;">No qualified holders found yet.</div>';
        return;
    }

    holders.forEach((holder, index) => {
        const shortWallet = `${holder.wallet.slice(0, 6)}...${holder.wallet.slice(-4)}`;
        const isQualified = index < 20; // Everyone in this list is top 20

        const row = document.createElement('div');
        // We use qualified for all of them since we sliced to 20
        row.className = `holder-item qualified`;
        
        // Format the balance to look nice (e.g., 1,234,567)
        const formattedScore = holder.balance.toLocaleString('en-US', {
            minimumFractionDigits: 0,
            maximumFractionDigits: 0
        });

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
