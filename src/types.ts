import type { components, operations } from "./openapi.js"

type Schemas = components["schemas"]

export type Address = Schemas["Address"]
export type Decimal = Schemas["Decimal"]
export type Transaction = Schemas["Transaction"]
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
export type Standing = Schemas["Standing"]
export type SeasonStandings = Schemas["SeasonStandings"]
export type ApiErrorBody = Schemas["Error"]
export type ApiErrorCode = ApiErrorBody["code"]

export type ListMarketsQuery = NonNullable<operations["listMarkets"]["parameters"]["query"]>
export type TradesQuery = NonNullable<operations["listTrades"]["parameters"]["query"]>
export type SeasonQuery = NonNullable<operations["getStandings"]["parameters"]["query"]>

/** A market address, or "latest" for this week's market. */
export type MarketRef = "latest" | Address
