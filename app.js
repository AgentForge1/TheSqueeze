const TOKEN_CONTRACT = "0x6d1523348ad84210ee51d08676618ff5dd2b2819"; 
const API_BASE = "https://api.montramarkets.xyz/api";
const RPC_URL = "https://rpc.elysium.gg"; 
const JACKPOT_WALLET = "0xYourJackpotWalletAddressHere"; // REPLACE THIS
const BURN_ADDRESS = "0x000000000000000000000000000000000000dEaD";

// Elysium Chain ID (You will need to verify this, it's often 0x2323 or similar)
const ELYSIUM_CHAIN_ID = "0x2323"; 

const IGNORED_ADDRESSES = [
    TOKEN_CONTRACT.toLowerCase(),
    "0x0000000000000000000000000000000000000000",
    BURN_ADDRESS.toLowerCase()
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

// --- REAL JACKPOT BALANCE IN HYPE (WITH DECIMALS) ---
async function fetchJackpotBalance() {
    if (JACKPOT_WALLET === "0xYourJackpotWalletAddressHere") {
        console.warn("Please set the JACKPOT_WALLET address in app.js");
        return;
    }

    try {
        const response = await fetch(RPC_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                jsonrpc: "2.0",
                method: "eth_getBalance",
                params: [JACKPOT_WALLET, "latest"],
                id: 1
            })
        });

        const data = await response.json();
        
        if (data.result) {
            const wei = BigInt(data.result);
            const hype = Number(wei) / 1e18;
            
            document.getElementById("jackpot").innerText = `${hype.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} HYPE`;
        }
    } catch (error) {
        console.error("Error fetching jackpot balance:", error);
    }
}

// --- REAL BURNED AMOUNT (DEFENSIVE CHECK) ---
async function fetchBurnedAmount() {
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
        
        if (data.result) {
            const burnedWei = BigInt(data.result);
            const burnedTokens = Number(burnedWei / 1000000000000000000n);
            
            let formattedBurned = burnedTokens.toString();
            if (burnedTokens > 1000000) {
                formattedBurned = (burnedTokens / 1000000).toFixed(1) + "M";
            } else if (burnedTokens > 1000) {
                formattedBurned = (burnedTokens / 1000).toFixed(1) + "K";
            }
            
            document.getElementById("burnedValue").innerText = formattedBurned;

            const burnedStat = document.querySelector('.burned-stat strong');
            if (burnedStat) {
                burnedStat.innerText = `${formattedBurned} SQZ`;
            }
        }
    } catch (error) {
        console.error("Error fetching burned amount:", error);
    }
}

// --- CONNECT WALLET LOGIC (WITH CHAIN CHECK) ---
window.connectWallet = async function() {
    if (!window.ethereum) {
        alert("Please install MetaMask or Rabby to use this feature.");
        return;
    }

    try {
        // 1. Request accounts
        const accounts = await window.ethereum.request({ method: 'eth_requestAccounts' });
        const walletAddress = accounts[0];
        
        // 2. Check the current chain ID
        const currentChainId = await window.ethereum.request({ method: 'eth_chainId' });
        
        if (currentChainId !== ELYSIUM_CHAIN_ID) {
            // Wrong network
            alert("Please switch your wallet to the Elysium Network to continue.");
            
            // Optionally, try to prompt the switch automatically
            try {
                await window.ethereum.request({
                    method: 'wallet_switchEthereumChain',
                    params: [{ chainId: ELYSIUM_CHAIN_ID }],
                });
            } catch (switchError) {
                // This error code indicates that the chain has not been added to MetaMask
                if (switchError.code === 4902) {
                    alert("Please add the Elysium Network to your wallet manually.");
                }
            }
            return; // Stop execution if wrong chain
        }

        // 3. If correct network, proceed to search
        document.getElementById('walletInput').value = walletAddress;
        window.searchWallet();
        
    } catch (error) {
        console.error("User rejected the request or error connecting:", error);
    }
};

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
                    currentScore = parseFloat(posData.balance) / 1e18;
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
