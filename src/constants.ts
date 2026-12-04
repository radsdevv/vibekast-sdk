/** Base Sepolia. Every VibeKast market and transaction is on this chain. */
export const CHAIN_ID = 84532
/** The on-chain MarketRegistry of each series. `latest()` is that series' newest market. */
export const REGISTRY_ADDRESSES = {
  daily: "0x589e0d38B94eD8429294102ad478df7617Ece190",
  weekly: "0x7C1E4bdA9a5Bd57236336Bae96966918F5eC99FC",
  monthly: "0x586125f5679E1d22728EFdA2784da4a93ce4EbCd",
} as const
/** The weekly series' registry. Same as `REGISTRY_ADDRESSES.weekly`. */
export const REGISTRY_ADDRESS = REGISTRY_ADDRESSES.weekly
/** Wallets below this balance (0.0001 ETH) can use the free gas faucet. */
export const FAUCET_THRESHOLD_WEI = 100_000_000_000_000n
