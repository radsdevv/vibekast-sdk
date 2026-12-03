import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { createPublicClient, createWalletClient, encodeFunctionData, http, parseAbi } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { baseSepolia } from "viem/chains"
import { createClient, formatDecimal, isVibeKastError, parseDecimal, VibeKastError, type Order } from "../src/index.js"
import { REGISTRY_ADDRESSES } from "../src/index.js"
import { checkOrder, createTrader, readCurrentMarket, type ChainReader, type ChainWriter } from "../src/viem.js"

const MARKET = "0xF927336Ca5C16A5Bbd90a9BcC33377f8B23Ecde0"
const COLLATERAL = "0x1111111111111111111111111111111111111111"
const OTHER = "0x2222222222222222222222222222222222222222"

function mockFetch(handler: (url: URL, init: RequestInit) => { status?: number; body: unknown }) {
  const calls: { url: URL; init: RequestInit }[] = []
  const fetch = (async (input: URL | RequestInfo, init: RequestInit = {}) => {
    const url = new URL(String(input))
    calls.push({ url, init })
    const { status = 200, body } = handler(url, init)
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status })
  }) as typeof globalThis.fetch
  return { fetch, calls }
}

describe("decimals", () => {
  it("round-trips exact values", () => {
    assert.equal(parseDecimal("1.5", 18), 1_500_000_000_000_000_000n)
    assert.equal(parseDecimal("0.052278656434943739"), 52_278_656_434_943_739n)
    assert.equal(parseDecimal("-2", 6), -2_000_000n)
    assert.equal(formatDecimal(52_278_656_434_943_739n), "0.052278656434943739")
    assert.equal(formatDecimal(1_500_000n, 6), "1.5")
    assert.equal(formatDecimal(-5n, 2), "-0.05")
    assert.equal(formatDecimal(0n), "0")
  })
  it("refuses to round or parse junk", () => {
    assert.throws(() => parseDecimal("0.1234567", 6), RangeError)
    assert.throws(() => parseDecimal("1e3"), RangeError)
    assert.equal(parseDecimal("0.1230000", 6), 123_000n)
  })
})

describe("client", () => {
  it("builds paths and query strings", async () => {
    const { fetch, calls } = mockFetch(() => ({ body: { markets: [], trades: [], hasMore: false, nextFromBlock: null, complete: true } }))
    const client = createClient({ baseUrl: "https://example.test/", fetch })
    await client.listMarkets({ status: "settled" })
    await client.getTrades(MARKET, { fromBlock: 10, limit: 5 })
    await client.getSeason({ limit: 3, agentsOnly: true })
    assert.deepEqual(
      calls.map((c) => c.url.pathname + c.url.search),
      ["/api/v2/markets?status=settled", `/api/v2/markets/${MARKET}/trades?fromBlock=10&limit=5`, "/api/v2/season?limit=3&agentsOnly=true"],
    )
  })

  it("passes the series to every endpoint that takes one", async () => {
    const { fetch, calls } = mockFetch(() => ({ body: { markets: [], trades: [], hasMore: false, nextFromBlock: null, complete: true } }))
    const client = createClient({ baseUrl: "https://example.test", fetch })
    await client.listMarkets({ series: "daily", status: "settled" })
    await client.getMarket("latest", { series: "daily" })
    await client.getMarket()
    await client.getTrades("latest", { series: "monthly", limit: 5 })
    await client.getWallet(MARKET, { series: "daily" })
    await client.getResults({ wallet: MARKET })
    await client.buildOrder({ series: "daily", budget: 5, quantiles: [1, 2, 3, 4, 5, 6, 7] })
    assert.deepEqual(
      calls.slice(0, 6).map((c) => c.url.pathname + c.url.search),
      [
        "/api/v2/markets?series=daily&status=settled",
        "/api/v2/markets/latest?series=daily",
        "/api/v2/markets/latest",
        "/api/v2/markets/latest/trades?series=monthly&limit=5",
        `/api/v2/wallets/${MARKET}?series=daily`,
        `/api/v2/results?wallet=${MARKET}`,
      ],
    )
    assert.equal(JSON.parse(String(calls[6]!.init.body)).series, "daily")
  })

  it("sends JSON bodies", async () => {
    const { fetch, calls } = mockFetch(() => ({ body: { agent: { name: "x" } } }))
    const agent = await createClient({ fetch }).registerAgent({ name: "x", wallet: MARKET, issuedAt: "t", signature: "0x" })
    assert.equal(agent.name, "x")
    assert.equal(calls[0]!.init.method, "POST")
    assert.equal(new Headers(calls[0]!.init.headers).get("content-type"), "application/json")
    assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), { name: "x", wallet: MARKET, issuedAt: "t", signature: "0x" })
  })

  it("maps API errors to codes", async () => {
    const { fetch } = mockFetch(() => ({ status: 409, body: { code: "MARKET_CLOSED", message: "closed" } }))
    await assert.rejects(createClient({ fetch }).buildOrder({ budget: 5, quantiles: [1, 2, 3, 4, 5, 6, 7] }), (err) => {
      assert.ok(isVibeKastError(err, "MARKET_CLOSED"))
      assert.equal(err.status, 409)
      return true
    })
  })

  it("flags responses that are not API errors", async () => {
    const { fetch } = mockFetch(() => ({ status: 502, body: "<html>bad gateway</html>" }))
    await assert.rejects(createClient({ fetch }).getMarket(), (err) => isVibeKastError(err, "BAD_RESPONSE") && err.status === 502)
  })

  it("wraps network failures", async () => {
    const fetch = (async () => {
      throw new TypeError("fetch failed")
    }) as typeof globalThis.fetch
    await assert.rejects(createClient({ fetch }).getMarket(), (err) => isVibeKastError(err, "NETWORK_ERROR"))
  })

  it("pages through trades until the API has no more", async () => {
    const pages: Record<string, unknown> = {
      start: { trades: [{ block: 1 }, { block: 2 }], hasMore: true, nextFromBlock: 3, complete: false },
      "3": { trades: [{ block: 5 }], hasMore: false, nextFromBlock: 6, complete: false },
    }
    const { fetch, calls } = mockFetch((url) => ({ body: pages[url.searchParams.get("fromBlock") ?? "start"] }))
    const iterator = createClient({ fetch }).iterateTrades("latest", { limit: 2 })
    const blocks: number[] = []
    let result = await iterator.next()
    while (!result.done) {
      blocks.push(result.value.block)
      result = await iterator.next()
    }
    assert.deepEqual(blocks, [1, 2, 5])
    assert.deepEqual(result.value, { nextFromBlock: 6, complete: false })
    assert.equal(calls.length, 2)
    assert.equal(calls[1]!.url.searchParams.get("limit"), "2")
  })
})

describe("createTrader", () => {
  it("accepts viem clients built with the baseSepolia chain", () => {
    const account = privateKeyToAccount(generatePrivateKey())
    const walletClient = createWalletClient({ account, chain: baseSepolia, transport: http("http://127.0.0.1:1") })
    const publicClient = createPublicClient({ chain: baseSepolia, transport: http("http://127.0.0.1:1") })
    const trader = createTrader({ walletClient, publicClient })
    assert.equal(trader.address, account.address)
  })

  it("requires an account", () => {
    const walletClient = createWalletClient({ chain: baseSepolia, transport: http("http://127.0.0.1:1") })
    const publicClient = createPublicClient({ chain: baseSepolia, transport: http("http://127.0.0.1:1") })
    assert.throws(() => createTrader({ walletClient, publicClient }), (err) => isVibeKastError(err, "NO_ACCOUNT"))
  })
})

const erc20 = parseAbi(["function approve(address spender, uint256 amount) returns (bool)", "function transfer(address to, uint256 amount) returns (bool)"])
const market = parseAbi(["function buy(uint256[] shares, uint256 maxCost) returns (uint256)", "function sell(uint256[] shares, uint256 minProceeds) returns (uint256)"])
const maxCost = 10_100_000_000_000_000_000n
const shares = [0n, 3_000_000_000_000_000_000n, 7_000_000_000_000_000_000n]

function order(overrides: Partial<Order> = {}, txs?: Order["transactions"]): Order {
  return {
    chainId: 84532,
    series: "weekly",
    market: MARKET,
    quote: { cost: "9.9", fee: "0.099", total: "9.999" },
    maxCost: "10.1",
    maxCostWad: maxCost.toString(),
    shares: ["0", "3", "7"],
    sharesWad: shares.map(String),
    activeRanges: 2,
    transactions: txs ?? [
      { to: COLLATERAL, data: encodeFunctionData({ abi: erc20, functionName: "approve", args: [MARKET, maxCost] }), value: "0", description: "approve" },
      { to: MARKET, data: encodeFunctionData({ abi: market, functionName: "buy", args: [shares, maxCost] }), value: "0", description: "buy" },
    ],
    wallet: null,
    note: "",
    ...overrides,
  }
}
describe("checkOrder", () => {
  const expected = { budget: 10, market: MARKET, collateral: COLLATERAL } as const
  const rejects = (o: Order, e: Parameters<typeof checkOrder>[1] = expected) =>
    assert.throws(() => checkOrder(o, e), (err) => err instanceof VibeKastError && err.code === "ORDER_REJECTED")

  it("accepts a well-formed approve + buy", () => {
    checkOrder(order(), expected)
    checkOrder(order({}, [order().transactions[1]!]), { ...expected, budget: "10" })
  })

  it("rejects the wrong market, chain or collateral", () => {
    rejects(order({ market: OTHER }))
    rejects(order({ chainId: 1 as 84532 }))
    rejects(order(), { ...expected, collateral: OTHER })
  })

  it("rejects a spend cap above budget plus slippage", () => {
    rejects(order(), { ...expected, budget: 9.9 })
    // 9.9 * 1.03 = 10.197 covers the 10.1 cap; 9.9 * 1.02 = 10.098 does not.
    checkOrder(order(), { ...expected, budget: 9.9, slippageBps: 300 })
    rejects(order(), { ...expected, budget: 9.9, slippageBps: 200 })
  })

  it("rejects ETH, extra or foreign calls", () => {
    const [approve, buy] = order().transactions as [Order["transactions"][0], Order["transactions"][0]]
    rejects(order({}, [approve, { ...buy, value: "1" as "0" }]))
    rejects(order({}, [approve, buy, buy]))
    rejects(order({}, [approve]))
    rejects(order({}, [{ ...approve, data: encodeFunctionData({ abi: erc20, functionName: "transfer", args: [OTHER, maxCost] }) }, buy]))
    rejects(order({}, [approve, { ...buy, data: encodeFunctionData({ abi: market, functionName: "sell", args: [shares, 0n] }) }]))
    rejects(order({}, [approve, { ...buy, data: "0xdeadbeef" }]))
    rejects(order({}, [approve, { ...buy, to: OTHER }]))
  })

  it("rejects approvals to another spender or above the cap", () => {
    const buy = order().transactions[1]!
    rejects(order({}, [{ to: COLLATERAL, data: encodeFunctionData({ abi: erc20, functionName: "approve", args: [OTHER, maxCost] }), value: "0", description: "" }, buy]))
    rejects(order({}, [{ to: COLLATERAL, data: encodeFunctionData({ abi: erc20, functionName: "approve", args: [MARKET, maxCost + 1n] }), value: "0", description: "" }, buy]))
  })

  it("rejects a buy that differs from the quote", () => {
    const approve = order().transactions[0]!
    rejects(order({}, [approve, { to: MARKET, data: encodeFunctionData({ abi: market, functionName: "buy", args: [[0n, 3n, 7n], maxCost] }), value: "0", description: "" }]))
    rejects(order({}, [approve, { to: MARKET, data: encodeFunctionData({ abi: market, functionName: "buy", args: [shares, maxCost + 1n] }), value: "0", description: "" }]))
  })
})

describe("series", () => {
  const account = privateKeyToAccount(generatePrivateKey())

  function fakeChain({ open = true } = {}) {
    const registries: string[] = []
    const publicClient = {
      async readContract({ address, functionName }: { address: string; functionName: string }) {
        if (functionName === "latest") {
          registries.push(address)
          return MARKET
        }
        if (functionName === "collateral") return COLLATERAL
        if (functionName === "isOpen") return open
        throw new Error(`unexpected read ${functionName}`)
      },
      getChainId: async () => 84532,
      getBalance: async () => 0n,
      estimateGas: async () => 0n,
      waitForTransactionReceipt: async () => ({ status: "success" as const }),
    } as unknown as ChainReader
    const walletClient = {
      account,
      getChainId: async () => 84532,
      sendTransaction: async () => {
        throw new Error("a dry run must not send")
      },
      signMessage: async () => "0x",
    } as unknown as ChainWriter
    return { publicClient, walletClient, registries }
  }

  it("reads each series from its own registry", async () => {
    const { publicClient, registries } = fakeChain()
    assert.deepEqual(await readCurrentMarket(publicClient), { market: MARKET, collateral: COLLATERAL, open: true })
    await readCurrentMarket(publicClient, "daily")
    await readCurrentMarket(publicClient, "monthly")
    assert.deepEqual(registries, [REGISTRY_ADDRESSES.weekly, REGISTRY_ADDRESSES.daily, REGISTRY_ADDRESSES.monthly])
    assert.equal(new Set(Object.values(REGISTRY_ADDRESSES)).size, 3)
  })

  it("forecasts on the weekly market unless told otherwise", async () => {
    const chain = fakeChain()
    const { fetch, calls } = mockFetch(() => ({ body: order() }))
    const trader = createTrader({ ...chain, client: createClient({ fetch }) })
    const result = await trader.forecast({ quantiles: [1, 2, 3, 4, 5, 6, 7], budget: 10, dryRun: true })
    assert.deepEqual(result.hashes, [])
    assert.equal(JSON.parse(String(calls[0]!.init.body)).series, "weekly")
    assert.deepEqual(chain.registries, [REGISTRY_ADDRESSES.weekly])
  })

  it("forecasts on the daily market per call or per trader", async () => {
    for (const how of ["call", "trader"] as const) {
      const chain = fakeChain()
      const { fetch, calls } = mockFetch(() => ({ body: order({ series: "daily" }) }))
      const trader = createTrader({ ...chain, client: createClient({ fetch }), series: how === "trader" ? "daily" : undefined })
      await trader.forecast({ quantiles: [1, 2, 3, 4, 5, 6, 7], budget: 10, dryRun: true, series: how === "call" ? "daily" : undefined })
      assert.equal(JSON.parse(String(calls[0]!.init.body)).series, "daily", how)
      assert.deepEqual(chain.registries, [REGISTRY_ADDRESSES.daily], how)
    }
  })

  it("refuses an order built for another series", async () => {
    const chain = fakeChain()
    const { fetch } = mockFetch(() => ({ body: order({ series: "weekly" }) }))
    const trader = createTrader({ ...chain, client: createClient({ fetch }) })
    await assert.rejects(trader.forecast({ quantiles: [1, 2, 3, 4, 5, 6, 7], budget: 10, dryRun: true, series: "daily" }), (err) =>
      isVibeKastError(err, "ORDER_REJECTED"),
    )
  })

  it("names the series when its market is closed", async () => {
    const chain = fakeChain({ open: false })
    const { fetch } = mockFetch(() => ({ body: order({ series: "daily" }) }))
    const trader = createTrader({ ...chain, client: createClient({ fetch }), series: "daily" })
    await assert.rejects(trader.forecast({ quantiles: [1, 2, 3, 4, 5, 6, 7], budget: 10, dryRun: true }), (err) => {
      assert.ok(isVibeKastError(err, "MARKET_CLOSED"))
      assert.match(err.message, /Today's market/)
      return true
    })
  })

  it("asks for the wallet and its results in the trader's series", async () => {
    const chain = fakeChain()
    const { fetch, calls } = mockFetch(() => ({ body: {} }))
    const trader = createTrader({ ...chain, client: createClient({ baseUrl: "https://example.test", fetch }), series: "daily" })
    await trader.getWallet()
    await trader.getWallet({ series: "weekly" })
    await trader.getResults()
    assert.deepEqual(
      calls.map((c) => c.url.pathname + c.url.search),
      [`/api/v2/wallets/${account.address}?series=daily`, `/api/v2/wallets/${account.address}?series=weekly`, `/api/v2/results?wallet=${account.address}`],
    )
  })
})
