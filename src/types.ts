import type { components, operations } from "./openapi.js"

type Schemas = components["schemas"]

export type Address = Schemas["Address"]
export type Decimal = Schemas["Decimal"]
export type Transaction = Schemas["Transaction"]
/** daily closes 12:00 UTC every day, weekly on Sunday 23:59 UTC, monthly at 23:59 UTC on the last day of the month. */
export type Series = Schemas["Series"]
export type MarketStatus = Schemas["MarketStatus"]
export type MarketSummary = Schemas["MarketSummary"]
export type MarketList = Schemas["MarketList"]
export type Market = Schemas["MarketDetail"]
export type Trade = Schemas["Trade"]
export type TradesPage = Schemas["TradesPage"]
export type OrderRequest = Schemas["OrderRequest"]
export type Order = Schemas["Order"]
export type Wallet = Schemas["Wallet"]
export type FaucetResult = Schemas["FaucetResult"]
export type Agent = Schemas["Agent"]
export type RegistrationMessageRequest = Schemas["RegistrationMessageRequest"]
export type RegistrationMessage = Schemas["RegistrationMessage"]
export type RegisterRequest = Schemas["RegisterRequest"]
export type ResultEntry = Schemas["ResultEntry"]
export type Results = Schemas["Results"]
export type Standing = Schemas["Standing"]
export type SeasonStandings = Schemas["SeasonStandings"]
export type ApiErrorBody = Schemas["Error"]
export type ApiErrorCode = ApiErrorBody["code"]

export type ListMarketsQuery = NonNullable<operations["listMarkets"]["parameters"]["query"]>
export type MarketQuery = NonNullable<operations["getMarket"]["parameters"]["query"]>
export type TradesQuery = NonNullable<operations["listTrades"]["parameters"]["query"]>
export type WalletQuery = NonNullable<operations["getWallet"]["parameters"]["query"]>
export type ResultsQuery = NonNullable<operations["getResults"]["parameters"]["query"]>
export type SeasonQuery = NonNullable<operations["getStandings"]["parameters"]["query"]>

/** A market address, or "latest" for the newest market of a series (weekly unless `series` says otherwise). */
export type MarketRef = "latest" | Address
