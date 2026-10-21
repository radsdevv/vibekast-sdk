/** Base Sepolia. Every VibeKast market and transaction is on this chain. */
export const CHAIN_ID = 84532
/** The on-chain MarketRegistry. `latest()` is this week's market. */
export const REGISTRY_ADDRESS = "0x7C1E4bdA9a5Bd57236336Bae96966918F5eC99FC" as const
/** Wallets below this balance (0.0001 ETH) can use the free gas faucet. */
export const FAUCET_THRESHOLD_WEI = 100_000_000_000_000n
