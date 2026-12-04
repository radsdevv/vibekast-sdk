// Read-only checks against the live API and chain. Sends nothing.
// Run: npm run smoke   (VIBEKAST_URL overrides the site)
import { createPublicClient, http } from "viem"
import { baseSepolia } from "viem/chains"
import { createClient, parseDecimal } from "../src/index.js"
import { checkOrder, readCurrentMarket } from "../src/viem.js"

const client = createClient({ baseUrl: process.env.VIBEKAST_URL })
const publicClient = createPublicClient({ chain: baseSepolia, transport: http(process.env.RPC_URL) })
const check = (ok: boolean, what: string) => {
  if (!ok) throw new Error(`smoke: ${what}`)
  console.log(`ok  ${what}`)
}

const [market, onchain, markets] = await Promise.all([client.getMarket(), readCurrentMarket(publicClient), client.listMarkets()])
check(market.address.toLowerCase() === onchain.market.toLowerCase(), `API latest market ${market.label} matches the registry`)
check(market.collateral.toLowerCase() === onchain.collateral.toLowerCase(), "collateral matches the chain")
const total = market.ranges.reduce((sum, r) => sum + parseDecimal(r.probability), 0n)
check(total > 999_999_000_000_000_000n && total < 1_000_001_000_000_000_000n, `range probabilities sum to 1 (${market.ranges.length} ranges)`)
check(markets.length > 1 && markets[0]!.address === market.address, `${markets.length} markets listed, newest first`)

const page = await client.getTrades("latest", { limit: 3 })
check(page.trades.length <= 3 && page.trades.every((t, i, all) => i === 0 || t.block >= all[i - 1]!.block), `trades page: ${page.trades.length} trades, hasMore=${page.hasMore}`)

if (market.open && onchain.open) {
  const mid = Number(market.spot?.price ?? 80_000)
  const quantiles = [-0.06, -0.04, -0.015, 0, 0.015, 0.04, 0.06].map((d) => Math.round(mid * (1 + d)))
  const order = await client.buildOrder({ quantiles, budget: 5 })
  checkOrder(order, { budget: 5, market: onchain.market, collateral: onchain.collateral })
  check(true, `order for ${quantiles.join("/")} passes checkOrder: ${order.quote.total} tUSDC over ${order.activeRanges} ranges`)
} else {
  console.log("skip order check: market is closed")
}

const [daily, dailyOnchain] = await Promise.all([client.getMarket("latest", { series: "daily" }), readCurrentMarket(publicClient, "daily")])
check(daily.series === "daily" && daily.address.toLowerCase() === dailyOnchain.market.toLowerCase(), `API latest daily market ${daily.label} matches the daily registry`)
check(daily.collateral.toLowerCase() === dailyOnchain.collateral.toLowerCase() && daily.collateral !== market.collateral, "the daily market has its own collateral token")
if (daily.open && dailyOnchain.open) {
  const mid = Number(daily.spot?.price ?? 80_000)
  const quantiles = [-0.03, -0.02, -0.008, 0, 0.008, 0.02, 0.03].map((d) => Math.round(mid * (1 + d)))
  const order = await client.buildOrder({ series: "daily", quantiles, budget: 5 })
  checkOrder(order, { budget: 5, market: dailyOnchain.market, collateral: dailyOnchain.collateral, series: "daily" })
  check(true, `daily order passes checkOrder: ${order.quote.total} tUSDC over ${order.activeRanges} ranges`)
} else {
  console.log("skip daily order check: today's market is closed")
}
const monthly = await readCurrentMarket(publicClient, "monthly")
check((await client.getMarket("latest", { series: "monthly" })).address.toLowerCase() === monthly.market.toLowerCase(), "API latest monthly market matches the monthly registry")

const results = await client.getResults()
check(results.series === "daily" && results.entries.every((e, i, all) => i === 0 || e.skill <= all[i - 1]!.skill), `daily results for ${results.label}: ${results.entries.length} entries, best first`)

const season = await client.getSeason({ limit: 3 })
check(Array.isArray(season.rows), `season ${season.season.name} (${season.status}): ${season.rows.length} rows, ${season.ranked} ranked`)
console.log("smoke passed")
