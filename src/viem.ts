import {
  decodeFunctionData,
  isAddressEqual,
  parseAbi,
  type Account,
  type Address,
  type Chain,
  type Hash,
  type Hex,
  type PublicClient,
} from "viem"
import { createClient, type VibeKastClient } from "./client.js"
import { CHAIN_ID, FAUCET_THRESHOLD_WEI, REGISTRY_ADDRESSES } from "./constants.js"
import { formatDecimal, parseDecimal } from "./decimal.js"
import { VibeKastError, isVibeKastError } from "./errors.js"
import type { Agent, FaucetResult, Market, Order, Results, Series, Transaction, Wallet } from "./types.js"

export { CHAIN_ID, REGISTRY_ADDRESS, REGISTRY_ADDRESSES } from "./constants.js"

const ERC20_ABI = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function faucet()",
  "function balanceOf(address owner) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
])
const MARKET_ABI = parseAbi([
  "function buy(uint256[] shares, uint256 maxCost) returns (uint256)",
  "function collateral() view returns (address)",
  "function isOpen() view returns (bool)",
])
const REGISTRY_ABI = parseAbi(["function latest() view returns (address)"])

const DEFAULT_SLIPPAGE_BPS = 100
const MIN_GAS_WEI = 10_000_000_000_000n
const REGISTRATION_HEADER = "VibeKast Agent League registration"

/** Polls until `ready` is true, for up to ~30 s. Returns whether it became ready. */
async function waitFor(ready: () => Promise<boolean>, attempts = 15, delayMs = 2_000): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (await ready()) return true
    await new Promise((resolve) => setTimeout(resolve, delayMs))
  }
  return false
}

const SERIES_MARKET: Record<Series, string> = { daily: "Today's market", weekly: "This week's market", monthly: "This month's market" }

const reject = (reason: string): never => {
  throw new VibeKastError("ORDER_REJECTED", `Refusing to sign: ${reason}`)
}

function budgetUnits(budget: number | string): bigint {
  if (typeof budget === "number") {
    if (!Number.isFinite(budget) || budget <= 0) reject("budget must be a positive number")
    return parseDecimal(budget.toFixed(6))
  }
  return parseDecimal(budget)
}

export type OrderCheck = {
  /** The budget you asked for, fee included, in tUSDC. */
  budget: number | string
  /** The slippage you asked for. Defaults to the API default of 100 bps. */
  slippageBps?: number
  /** The market the order must be for. */
  market: Address
  /** That market's collateral token, the only contract an approval may target. */
  collateral: Address
  /** The series you asked for. When set, an order for another series is refused. */
  series?: Series
}

/**
 * Checks an order from the API before anything is signed: only an approval of this market's tUSDC to this
 * market and one buy on this market, no ETH, on Base Sepolia, and a spend cap within budget plus slippage.
 * Throws ORDER_REJECTED on any mismatch.
 */
export function checkOrder(order: Order, expected: OrderCheck): void {
  if (order.chainId !== CHAIN_ID) reject(`order is for chain ${order.chainId}, not ${CHAIN_ID}`)
  if (expected.series && order.series !== expected.series) reject(`order is for the ${order.series} series, not ${expected.series}`)
  if (!isAddressEqual(order.market as Address, expected.market)) reject(`order is for ${order.market}, not ${expected.market}`)

  const maxCost = BigInt(order.maxCostWad)
  const slippage = BigInt(expected.slippageBps ?? DEFAULT_SLIPPAGE_BPS)
  const cap = (budgetUnits(expected.budget) * (10_000n + slippage)) / 10_000n
  if (maxCost > cap) reject(`the order may spend ${order.maxCost} tUSDC, above your budget plus slippage`)

  const txs = order.transactions
  if (txs.length < 1 || txs.length > 2) reject(`expected 1 or 2 transactions, got ${txs.length}`)
  for (const tx of txs) if (tx.value !== "0") reject("a transaction sends ETH")

  const buy = txs[txs.length - 1]!
  if (!isAddressEqual(buy.to as Address, expected.market)) reject("the buy is not sent to the market")
  const buyCall = decode(MARKET_ABI, buy.data)
  if (buyCall.functionName !== "buy") reject(`the last transaction calls ${buyCall.functionName}, not buy`)
  const [shares, buyMax] = buyCall.args as readonly [readonly bigint[], bigint]
  if (buyMax !== maxCost) reject("the buy's spend cap differs from the quoted maxCost")
  if (shares.length !== order.sharesWad.length || shares.some((s, i) => s !== BigInt(order.sharesWad[i]!))) {
    reject("the buy's shares differ from the quoted shares")
  }

  if (txs.length === 2) {
    const approve = txs[0]!
    if (!isAddressEqual(approve.to as Address, expected.collateral)) reject("the approval is not for this market's tUSDC")
    const call = decode(ERC20_ABI, approve.data)
    if (call.functionName !== "approve") reject(`the first transaction calls ${call.functionName}, not approve`)
    const [spender, amount] = call.args as readonly [Address, bigint]
    if (!isAddressEqual(spender, expected.market)) reject("the approval's spender is not the market")
    if (amount > maxCost) reject("the approval exceeds the order's spend cap")
  }
}

function decode<const A extends typeof ERC20_ABI | typeof MARKET_ABI>(abi: A, data: string) {
  try {
    return decodeFunctionData({ abi, data: data as Hex })
  } catch {
    return reject("a transaction has calldata this SDK does not recognise")
  }
}

/**
 * The parts of a viem public client the SDK uses. Typed structurally so clients created with any chain
 * definition, including viem's `baseSepolia` with its OP-stack formatters, fit.
 */
export type ChainReader = {
  readContract: PublicClient["readContract"]
  getChainId(): Promise<number>
  getBalance(args: { address: Address }): Promise<bigint>
  estimateGas(args: { account: Account; to: Address; data: Hex; value: bigint }): Promise<bigint>
  waitForTransactionReceipt(args: { hash: Hash }): Promise<{ status: "success" | "reverted" }>
}

/** The parts of a viem wallet client the SDK uses. */
export type ChainWriter = {
  account: Account | undefined
  chain?: Chain | undefined
  getChainId(): Promise<number>
  sendTransaction(args: { account: Account; chain: Chain | null; to: Address; data: Hex; value: bigint; gas: bigint }): Promise<Hash>
  signMessage(args: { account: Account; message: string }): Promise<Hex>
}

/**
 * Reads the newest market of a series (weekly by default) from that series' on-chain registry, so the API is
 * never the only source for which contract you trade.
 */
export async function readCurrentMarket(
  publicClient: ChainReader,
  series: Series = "weekly",
): Promise<{ market: Address; collateral: Address; open: boolean }> {
  const registry = REGISTRY_ADDRESSES[series]
  if (!registry) throw new VibeKastError("INVALID_REQUEST", `Unknown series "${String(series)}". Use daily, weekly or monthly.`)
  const market = await publicClient.readContract({ address: registry, abi: REGISTRY_ABI, functionName: "latest" })
  const [collateral, open] = await Promise.all([
    publicClient.readContract({ address: market, abi: MARKET_ABI, functionName: "collateral" }),
    publicClient.readContract({ address: market, abi: MARKET_ABI, functionName: "isOpen" }),
  ])
  return { market, collateral, open }
}

export type TraderOptions = {
  /** A wallet client with an account, e.g. createWalletClient({ account: privateKeyToAccount(key), chain: baseSepolia, transport: http() }). */
  walletClient: ChainWriter
  /** A public client on Base Sepolia, used to read the registry and wait for receipts. */
  publicClient: ChainReader
  /** Defaults to createClient(). */
  client?: VibeKastClient
  /** The series this trader works on unless a call says otherwise. Defaults to weekly. */
  series?: Series
}

export type ForecastInput = {
  /** Which series' newest market to trade. Defaults to the trader's series. */
  series?: Series
  /** 7 BTC prices in USD at the 5th, 10th, 25th, 50th, 75th, 90th and 95th percentiles. */
  quantiles?: readonly (number | string)[]
  /** Alternative to quantiles: one non-negative weight per price range. */
  probs?: readonly (number | string)[]
  /** tUSDC to spend, fee included. */
  budget: number | string
  slippageBps?: number
  /** Build and check the order without sending anything. */
  dryRun?: boolean
}

export type ForecastResult = { order: Order; hashes: Hash[] }

/** Trades VibeKast from your own wallet. Keys never leave your process; every API transaction is checked before signing. */
export function createTrader({ walletClient, publicClient, client = createClient(), series: defaultSeries = "weekly" }: TraderOptions) {
  if (!walletClient.account) throw new VibeKastError("NO_ACCOUNT", "walletClient needs an account")
  const account: Account = walletClient.account
  const address = account.address

  async function assertChain() {
    const [walletChain, publicChain] = await Promise.all([walletClient.getChainId(), publicClient.getChainId()])
    if (walletChain !== CHAIN_ID || publicChain !== CHAIN_ID) {
      throw new VibeKastError("WRONG_CHAIN", `Both clients must be on Base Sepolia (${CHAIN_ID}); got ${walletChain} and ${publicChain}`)
    }
  }

  async function send(tx: Transaction): Promise<Hash> {
    const call = { account, to: tx.to as Address, data: tx.data as Hex, value: 0n }
    // Estimating broadcasts nothing, so it is safe to retry while RPC nodes catch up with the previous transaction.
    let gas: bigint | undefined
    let lastError: unknown
    for (let attempt = 0; attempt < 5 && gas === undefined; attempt++) {
      try {
        gas = await publicClient.estimateGas(call)
      } catch (err) {
        lastError = err
        await new Promise((resolve) => setTimeout(resolve, 3_000))
      }
    }
    if (gas === undefined) {
      throw new VibeKastError("TX_FAILED", `Transaction would revert: ${tx.description}`, null, { cause: lastError })
    }
    const hash = await walletClient.sendTransaction({ ...call, chain: walletClient.chain ?? null, gas: (gas * 12n) / 10n })
    const receipt = await publicClient.waitForTransactionReceipt({ hash })
    if (receipt.status !== "success") throw new VibeKastError("TX_FAILED", `Transaction ${hash} reverted: ${tx.description}`)
    return hash
  }

  return {
    address,
    client,
    /** The series used when a call does not name one. */
    series: defaultSeries,

    /** Balances and positions in the newest market of the series. */
    getWallet({ series = defaultSeries }: { series?: Series } = {}): Promise<Wallet> {
      return client.getWallet(address, { series })
    },

    /** The newest settled daily market's ranking, with this wallet's entry as `you` when it qualified. */
    getResults(): Promise<Results> {
      return client.getResults({ wallet: address })
    },

    /**
     * Claims free test ETH (0.0001, once per 24 hours) when the wallet holds less than `minWei`.
     * The default, 0.00001 ETH, covers a few approve + buy rounds. Returns null when no claim was needed.
     */
    async ensureGas({ minWei = MIN_GAS_WEI }: { minWei?: bigint } = {}): Promise<FaucetResult | null> {
      await assertChain()
      if ((await publicClient.getBalance({ address })) >= (minWei < FAUCET_THRESHOLD_WEI ? minWei : FAUCET_THRESHOLD_WEI)) return null
      let drip: FaucetResult
      try {
        drip = await client.requestTestEth(address)
      } catch (err) {
        if (isVibeKastError(err, "WALLET_HAS_GAS")) return null
        throw err
      }
      await publicClient.waitForTransactionReceipt({ hash: drip.txHash as Hash })
      // Load-balanced RPCs can lag the receipt; wait until the gas is visible so the next send can estimate.
      await waitFor(async () => (await publicClient.getBalance({ address })) > 0n)
      return drip
    },

    /**
     * Mints 10,000 tUSDC of the collateral token of the series' newest market to the wallet.
     * Every market has its own token, so a daily agent mints again for each day's market.
     */
    async mintTestUsdc({ series = defaultSeries }: { series?: Series } = {}): Promise<Hash> {
      await assertChain()
      const [market, onchain] = await Promise.all([client.getMarket("latest", { series }), readCurrentMarket(publicClient, series)])
      checkMarket(market, onchain)
      const tx = market.mintTestUsdc
      if (tx.value !== "0" || !isAddressEqual(tx.to as Address, onchain.collateral)) reject("the mint is not this market's tUSDC")
      if (decode(ERC20_ABI, tx.data).functionName !== "faucet") reject("the mint transaction is not faucet()")
      return send(tx)
    },

    /** Registers this wallet as an AI agent on the Season leaderboard. Signs one off-chain message; no gas. */
    async register(fields: { name: string; url?: string | null; description?: string | null }): Promise<Agent> {
      const { message, register } = await client.getRegistrationMessage({ ...fields, wallet: address })
      if (!message.startsWith(REGISTRATION_HEADER) || !message.includes(`Wallet: ${address.toLowerCase()}`)) {
        reject("the registration message is not for this wallet")
      }
      if (!message.includes(`Chain ID: ${CHAIN_ID}`)) reject("the registration message is for another chain")
      const signature = await walletClient.signMessage({ account, message })
      return client.registerAgent({ ...register, signature })
    },

    /** Builds an order for your forecast, checks it against the chain, then signs and sends it. */
    async forecast(input: ForecastInput): Promise<ForecastResult> {
      await assertChain()
      const { dryRun = false, series = defaultSeries, ...request } = input
      const [order, onchain] = await Promise.all([
        client.buildOrder({
          series,
          quantiles: request.quantiles ? [...request.quantiles] : undefined,
          probs: request.probs ? [...request.probs] : undefined,
          budget: request.budget,
          slippageBps: request.slippageBps,
          wallet: address,
        }),
        readCurrentMarket(publicClient, series),
      ])
      if (!onchain.open) throw new VibeKastError("MARKET_CLOSED", `${SERIES_MARKET[series]} is closed for trading.`)
      checkOrder(order, { budget: request.budget, slippageBps: request.slippageBps, market: onchain.market, collateral: onchain.collateral, series })
      if (dryRun) return { order, hashes: [] }
      // Read the balance ourselves, retrying briefly: RPC nodes (the API's and ours) can lag a mint that just landed.
      const needed = BigInt(order.maxCostWad)
      let balance = 0n
      await waitFor(async () => {
        balance = await publicClient.readContract({ address: onchain.collateral, abi: ERC20_ABI, functionName: "balanceOf", args: [address] })
        return balance >= needed
      })
      if (balance < needed) {
        throw new VibeKastError(
          "INSUFFICIENT_BALANCE",
          `The wallet holds ${formatDecimal(balance)} of this market's tUSDC; the order may cost ${order.maxCost}. Call mintTestUsdc({ series: "${series}" }) first.`,
        )
      }
      const hashes: Hash[] = []
      for (const [index, tx] of order.transactions.entries()) {
        hashes.push(await send(tx))
        if (index === 0 && order.transactions.length === 2) {
          // The buy's gas estimate can reach a node that hasn't seen the approval yet; wait until it shows.
          await waitFor(async () => {
            const allowance = await publicClient.readContract({ address: onchain.collateral, abi: ERC20_ABI, functionName: "allowance", args: [address, onchain.market] })
            return allowance >= needed
          })
        }
      }
      return { order, hashes }
    },
  }
}

function checkMarket(market: Market, onchain: { market: Address; collateral: Address }) {
  if (!isAddressEqual(market.address as Address, onchain.market)) reject(`the API's latest market ${market.address} is not the registry's ${onchain.market}`)
  if (!isAddressEqual(market.collateral as Address, onchain.collateral)) reject("the API's collateral token differs from the market's")
}

export type Trader = ReturnType<typeof createTrader>
