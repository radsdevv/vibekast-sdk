const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/

/**
 * Exact decimal string to integer units, e.g. parseDecimal("1.5", 18) === 1_500_000_000_000_000_000n.
 * Throws rather than rounding when the value has more fractional digits than `decimals`.
 */
export function parseDecimal(value: string, decimals = 18): bigint {
  const match = DECIMAL.exec(value.trim())
  if (!match) throw new RangeError(`Not a decimal number: ${JSON.stringify(value)}`)
  const [, sign, whole, fraction = ""] = match
  const trimmed = fraction.replace(/0+$/, "")
  if (trimmed.length > decimals) throw new RangeError(`${value} has more than ${decimals} decimal places`)
  const units = BigInt(whole! + trimmed.padEnd(decimals, "0"))
  return sign === "-" ? -units : units
}

/** Integer units to an exact decimal string without trailing zeros, e.g. formatDecimal(1_500_000n, 6) === "1.5". */
export function formatDecimal(units: bigint, decimals = 18): string {
  const negative = units < 0n
  const digits = (negative ? -units : units).toString().padStart(decimals + 1, "0")
  const whole = digits.slice(0, digits.length - decimals)
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, "")
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`
}
