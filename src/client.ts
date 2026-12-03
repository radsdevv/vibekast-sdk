import { VibeKastError } from "./errors.js"
import type {
  Address,
  Agent,
  ApiErrorBody,
  FaucetResult,
  ListMarketsQuery,
  Market,
  MarketList,
  MarketQuery,
  MarketRef,
  MarketSummary,
  Order,
  OrderRequest,
  RegisterRequest,
  RegistrationMessage,
  RegistrationMessageRequest,
  Results,
  ResultsQuery,
  SeasonQuery,
  SeasonStandings,
  Trade,
  TradesPage,
  TradesQuery,
  Wallet,
  WalletQuery,
} from "./types.js"

export const DEFAULT_BASE_URL = "https://www.vibekast.xyz"

export type ClientOptions = {
  /** Site origin. Defaults to https://www.vibekast.xyz. */
  baseUrl?: string
  /** Custom fetch, e.g. for proxies or tests. Defaults to the global fetch. */
  fetch?: typeof globalThis.fetch
  /** Extra headers sent with every request. */
  headers?: Record<string, string>
  /** Per-request timeout. Defaults to 60 seconds; trade pages can take tens of seconds. */
  timeoutMs?: number
}

type Query = Record<string, string | number | boolean | null | undefined>

function isApiError(body: unknown): body is ApiErrorBody {
  return (
    typeof body === "object" &&
    body !== null &&
    typeof (body as ApiErrorBody).code === "string" &&
    typeof (body as ApiErrorBody).message === "string"
  )
}

export function createClient(options: ClientOptions = {}) {
  const origin = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "")
  const api = `${origin}/api/v2`
  const doFetch = options.fetch ?? globalThis.fetch
  const timeoutMs = options.timeoutMs ?? 60_000

  async function request<T>(method: "GET" | "POST", path: string, init: { query?: Query; body?: unknown } = {}): Promise<T> {
    const url = new URL(api + path)
    for (const [key, value] of Object.entries(init.query ?? {})) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value))
    }
    let res: Response
    try {
      res = await doFetch(url, {
        method,
        headers: {
          accept: "application/json",
          ...(init.body === undefined ? {} : { "content-type": "application/json" }),
          ...options.headers,
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")
      throw new VibeKastError(
        timedOut ? "TIMEOUT" : "NETWORK_ERROR",
        timedOut ? `${method} ${path} timed out after ${timeoutMs} ms` : `${method} ${path} failed: ${String(err)}`,
        null,
        { cause: err },
      )
    }
    const text = await res.text()
    let body: unknown = null
    if (text) {
      try {
        body = JSON.parse(text)
      } catch {
        throw new VibeKastError("BAD_RESPONSE", `${method} ${path} returned non-JSON (HTTP ${res.status})`, res.status)
      }
    }
    if (!res.ok) {
      if (isApiError(body)) throw new VibeKastError(body.code, body.message, res.status)
      throw new VibeKastError("BAD_RESPONSE", `${method} ${path} failed with HTTP ${res.status}`, res.status)
    }
    return body as T
  }

  const marketPath = (market: MarketRef) => `/markets/${encodeURIComponent(market)}`

  const client = {
    baseUrl: origin,

    /** Every market of one series (weekly unless `series` is set), newest first, with settlement results once settled. */
    async listMarkets(query: ListMarketsQuery = {}): Promise<MarketSummary[]> {
      return (await request<MarketList>("GET", "/markets", { query })).markets
    },

    /** One market with live prices per range. Defaults to this week's market; pass `{ series: "daily" }` for today's. */
    getMarket(market: MarketRef = "latest", query: MarketQuery = {}): Promise<Market> {
      return request<Market>("GET", marketPath(market), { query })
    },

    /** One page of a market's trades, oldest first. Continue with `fromBlock: page.nextFromBlock` while `page.hasMore`. */
    getTrades(market: MarketRef = "latest", query: TradesQuery = {}): Promise<TradesPage> {
      return request<TradesPage>("GET", `${marketPath(market)}/trades`, { query })
    },

    /**
     * Every trade from `fromBlock` (default: the market's first block) up to now, fetched page by page.
     * The generator's return value says where to resume: for an open market, poll again later from `nextFromBlock`.
     */
    async *iterateTrades(
      market: MarketRef = "latest",
      query: TradesQuery = {},
    ): AsyncGenerator<Trade, { nextFromBlock: number | null; complete: boolean }, void> {
      let fromBlock = query.fromBlock
      for (;;) {
        const page = await client.getTrades(market, { ...query, fromBlock })
        yield* page.trades
        if (!page.hasMore || page.nextFromBlock === null) return { nextFromBlock: page.nextFromBlock, complete: page.complete }
        fromBlock = page.nextFromBlock
      }
    },

    /** Gas and tUSDC balances, positions in the newest market of a series (weekly by default), and next steps. */
    getWallet(wallet: Address, query: WalletQuery = {}): Promise<Wallet> {
      return request<Wallet>("GET", `/wallets/${encodeURIComponent(wallet)}`, { query })
    },

    /** Free Base Sepolia ETH for a wallet that has almost none. Once per wallet per 24 hours. */
    requestTestEth(wallet: Address): Promise<FaucetResult> {
      return request<FaucetResult>("POST", "/faucet", { body: { wallet } })
    },

    /** Unsigned approve + buy transactions for a forecast on the newest market of `series` (weekly by default). Nothing is sent; sign them from your own wallet. */
    buildOrder(order: OrderRequest): Promise<Order> {
      return request<Order>("POST", "/orders", { body: order })
    },

    /** The newest settled daily market with every forecaster ranked by skill. Pass your wallet to get your own entry as `you`. */
    getResults(query: ResultsQuery = {}): Promise<Results> {
      return request<Results>("GET", "/results", { query })
    },

    /** The exact text to sign before registering an agent. Valid for 10 minutes. */
    getRegistrationMessage(fields: RegistrationMessageRequest): Promise<RegistrationMessage> {
      return request<RegistrationMessage>("POST", "/agents/message", { body: fields })
    },

    /** Registers a signed agent so it appears on the Season leaderboard with an AI tag. */
    async registerAgent(registration: RegisterRequest): Promise<Agent> {
      return (await request<{ agent: Agent }>("POST", "/agents", { body: registration })).agent
    },

    async listAgents(): Promise<Agent[]> {
      return (await request<{ agents: Agent[] }>("GET", "/agents")).agents
    },

    /** Season standings ranked by total points. */
    getSeason(query: SeasonQuery = {}): Promise<SeasonStandings> {
      return request<SeasonStandings>("GET", "/season", { query })
    },
  }
  return client
}

export type VibeKastClient = ReturnType<typeof createClient>
