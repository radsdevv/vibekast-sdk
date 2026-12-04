// End-to-end: free gas -> free tUSDC -> one forecast on the newest market of a series, from your own key.
// PRIVATE_KEY=0x... SERIES=daily BUDGET=5 npx tsx examples/forecast.ts      (DRY_RUN=1 builds and checks only)
// SERIES is daily, weekly (the default) or monthly.
import { createPublicClient, createWalletClient, http, type Hex } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { baseSepolia } from "viem/chains"
import { createClient, parseDecimal, type Series } from "@vibekast/sdk"
import { createTrader } from "@vibekast/sdk/viem"

let key = process.env.PRIVATE_KEY as Hex | undefined
if (!key) {
  key = generatePrivateKey()
  console.log(`No PRIVATE_KEY set. New test wallet key (save it): ${key}`)
}
const series = (process.env.SERIES ?? "weekly") as Series
const transport = http(process.env.RPC_URL)
const account = privateKeyToAccount(key)
const trader = createTrader({
  walletClient: createWalletClient({ account, chain: baseSepolia, transport }),
  publicClient: createPublicClient({ chain: baseSepolia, transport }),
  client: createClient({ baseUrl: process.env.VIBEKAST_URL }),
  series,
})
console.log(`wallet ${trader.address}`)

const dryRun = process.env.DRY_RUN === "1"
const budget = process.env.BUDGET ?? "5"
if (!dryRun) {
  const drip = await trader.ensureGas()
  console.log(drip ? `test ETH received: ${drip.amountEth} ETH (${drip.explorer})` : "gas: enough already")
  const wallet = await trader.getWallet()
  if (parseDecimal(wallet.tUsdc) < parseDecimal(budget) * 2n) {
    console.log(`minted 10,000 tUSDC: ${await trader.mintTestUsdc()}`)
  }
}

// A simple baseline: a band around the current Chainlink price, wider in the tails.
const market = await trader.client.getMarket("latest", { series })
const spot = Number(market.spot?.price)
// The band scales with the time left: about 6% either side for a week, 2.3% for a day.
const days = Math.max(0.05, (market.closeTime - Date.now() / 1000) / 86_400)
const scale = Math.sqrt(days / 7)
const quantiles = [-0.06, -0.04, -0.015, 0, 0.015, 0.04, 0.06].map((d) => Math.round(spot * (1 + d * scale)))
console.log(`${market.label}: spot ${spot}, forecast ${quantiles.join(" / ")}`)

const { order, hashes } = await trader.forecast({ quantiles, budget, dryRun })
console.log(`order: ${order.quote.total} tUSDC over ${order.activeRanges} ranges (cap ${order.maxCost})`)
for (const hash of hashes) console.log(`sent https://sepolia.basescan.org/tx/${hash}`)
