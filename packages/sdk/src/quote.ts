import {
  type Address,
  type Hex,
  getAddress,
  hashTypedData,
  keccak256,
  stringToHex,
  isAddress,
  isHex,
  zeroAddress,
} from "viem";

export const POLICY_HASH = keccak256(
  stringToHex(
    "Blue.singleCollateral.cursor=300000000000000000.rcf=0.gates=0.v1",
  ),
);
export const DAY = 86_400n;
export const WAD = 10n ** 18n;
export const CANCELLATION = (1n << 128n) - 1n;
// The deployed tick-only product predates supportsExactApr().
export const BASE_TICK_PRODUCT = "0x818950783F5E8135Eab848a695518763c24e9625";

export function usesExactApr(chainId: number, baseSupportsExactApr = false) {
  return (
    chainId === 31337 ||
    chainId === 31338 ||
    (chainId === 8453 && baseSupportsExactApr)
  );
}

// TermProduct wire encoding. The wallet signs the untagged basis points.
export const APR_FLAG = 0x8000;
export const MAX_TICK = 6744;
export const NO_BLUE_MARKET = `0x${"00".repeat(32)}` as Hex;
export const quoteTypes = {
  Quote: [
    { name: "tradingMarketId", type: "bytes32" },
    { name: "maker", type: "address" },
    { name: "buy", type: "bool" },
    { name: "tenor", type: "uint32" },
    { name: "start", type: "uint64" },
    { name: "expiry", type: "uint64" },
    { name: "tick", type: "uint16" },
    { name: "maxAssets", type: "uint128" },
    { name: "continuousFeeCap", type: "uint32" },
    { name: "allowedTaker", type: "address" },
    { name: "policyHash", type: "bytes32" },
    { name: "salt", type: "bytes32" },
    { name: "collateralPerUnitWad", type: "uint128" },
    { name: "maxCollateral", type: "uint128" },
    { name: "blueMarketId", type: "bytes32" },
    { name: "revolving", type: "bool" },
    { name: "lockCollateral", type: "bool" },
  ],
} as const;

export type Quote = {
  tradingMarketId: Hex;
  maker: Address;
  buy: boolean;
  tenor: number;
  start: bigint;
  expiry: bigint;
  tick: number;
  maxAssets: bigint;
  continuousFeeCap: number;
  allowedTaker: Address;
  policyHash: Hex;
  salt: Hex;
  collateralPerUnitWad: bigint;
  maxCollateral: bigint;
  blueMarketId: Hex;
  revolving: boolean;
  lockCollateral: boolean;
};

export type SignedQuote = { quote: Quote; signature: Hex };
export type FillRequest = {
  units: bigint;
  assetLimit: bigint;
  collateralIndex: number;
  collateralAssets: bigint;
};

export function typedQuote(
  chainId: number,
  verifyingContract: Address,
  quote: Quote,
) {
  const domain = {
    name: "Morpho Midnight Term Product",
    version: "4",
    chainId,
    verifyingContract,
  } as const;
  const { tick, ...fields } = quote;
  const apr =
    tick >= APR_FLAG &&
    usesExactApr(
      chainId,
      verifyingContract.toLowerCase() !== BASE_TICK_PRODUCT.toLowerCase(),
    );
  const types: import("viem").TypedData = {
    Quote: quoteTypes.Quote.map((field) =>
      apr && field.name === "tick"
        ? ({ name: "aprBps", type: "uint16" } as const)
        : field,
    ),
  };
  const message = apr ? { ...fields, aprBps: tick - APR_FLAG } : quote;
  return { domain, types, primaryType: "Quote", message } as const;
}

export function digestQuote(
  chainId: number,
  verifyingContract: Address,
  quote: Quote,
) {
  return hashTypedData(typedQuote(chainId, verifyingContract, quote));
}

export function address(value: unknown): Address {
  if (typeof value !== "string" || !isAddress(value, { strict: false })) {
    throw new Error("Expected an Ethereum address");
  }
  return getAddress(value);
}

export function fixedHex(value: unknown, bytes: number): Hex {
  if (
    typeof value !== "string" ||
    !isHex(value, { strict: true }) ||
    value.length !== 2 + bytes * 2
  ) {
    throw new Error(`Expected a ${bytes}-byte hexadecimal value`);
  }
  return value.toLowerCase() as Hex;
}

export function uint(value: unknown, bits: number): bigint {
  const validNumber = typeof value === "number" && Number.isSafeInteger(value);
  const validString =
    typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value);
  if (typeof value !== "bigint" && !validNumber && !validString)
    throw new Error(`Expected a uint${bits}`);
  const parsed = BigInt(value as string | number | bigint);
  if (parsed < 0n || parsed >= 1n << BigInt(bits))
    throw new Error(`Value exceeds uint${bits}`);
  return parsed;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected an object");
  return value as Record<string, unknown>;
}

export function parseSignedQuote(value: unknown): SignedQuote {
  const input = record(value);
  return {
    quote: parseQuote(input.quote),
    signature: fixedHex(input.signature, 65),
  };
}
export function parseQuote(value: unknown): Quote {
  const q = record(value);
  if (typeof q.buy !== "boolean")
    throw new Error("Expected buy to be a boolean");
  if (typeof q.revolving !== "boolean")
    throw new Error("Expected revolving to be a boolean");
  if (q.lockCollateral !== undefined && typeof q.lockCollateral !== "boolean")
    throw new Error("Expected lockCollateral to be a boolean");
  return {
    maker: address(q.maker),
    buy: q.buy,
    tenor: Number(uint(q.tenor, 32)),
    start: uint(q.start, 64),
    expiry: uint(q.expiry, 64),
    tick: Number(uint(q.tick, 16)),
    maxAssets: uint(q.maxAssets, 128),
    continuousFeeCap: Number(uint(q.continuousFeeCap, 32)),
    allowedTaker: address(q.allowedTaker ?? zeroAddress),
    tradingMarketId: fixedHex(q.tradingMarketId, 32),
    policyHash: fixedHex(q.policyHash, 32),
    salt: fixedHex(q.salt, 32),
    collateralPerUnitWad: uint(q.collateralPerUnitWad, 128),
    maxCollateral: uint(q.maxCollateral, 128),
    blueMarketId: fixedHex(q.blueMarketId, 32),
    revolving: q.revolving,
    lockCollateral: q.lockCollateral ?? false,
  };
}

export function json(value: unknown, spaces?: number) {
  return JSON.stringify(
    value,
    (_key, field) => (typeof field === "bigint" ? String(field) : field),
    spaces,
  );
}
