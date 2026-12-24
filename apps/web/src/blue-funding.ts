import type { Address, Hex } from "viem";
import { request } from "./market";
export type LendSource =
  | { type: "wallet" }
  | { type: "blue"; market: Hex; salt: Hex; callback: Address };

export function sameLendSource(left: LendSource, right: LendSource) {
  return (
    left.type === right.type &&
    (left.type === "wallet" ||
      (right.type === "blue" &&
        left.market.toLowerCase() === right.market.toLowerCase() &&
        left.salt.toLowerCase() === right.salt.toLowerCase() &&
        left.callback.toLowerCase() === right.callback.toLowerCase()))
  );
}

export function canFundLend(
  source: LendSource,
  assets: bigint,
  funding: {
    ready: boolean;
    selection?: LendSource;
    available?: bigint;
  },
) {
  return (
    assets > 0n &&
    funding.ready &&
    !!funding.selection &&
    sameLendSource(source, funding.selection) &&
    assets <= (funding.available ?? 0n)
  );
}

export type BlueFundingPosition = {
  salt: Hex;
  callback: Hex;
  blueMarketId: Hex;
  withdrawable: string;
  reserved: string;
  availableToQuote: string;
};

export type BlueFunding = {
  snapshot: { blockNumber: string; timestamp: string; stale: boolean };
  positions: BlueFundingPosition[];
  withdrawable: string;
  reserved: string;
  availableToQuote: string;
};

export async function readBlueFunding(
  deployment: string,
  wallet: string,
  blueMarket: string,
  tenor: number,
  salt?: Hex,
  signal?: AbortSignal,
) {
  const params = new URLSearchParams({
    deployment,
    wallet,
    blueMarket,
    tenor: String(tenor),
    side: "bid",
    funding: "blue",
    ...(salt ? { salt } : {}),
  });
  const funding = await request<BlueFunding>(`/reserved?${params}`, { signal });
  if (
    funding.snapshot?.stale !== false ||
    !Array.isArray(funding.positions) ||
    typeof funding.withdrawable !== "string" ||
    typeof funding.reserved !== "string" ||
    typeof funding.availableToQuote !== "string"
  )
    throw new Error("Blue funding balance unavailable.");
  return funding;
}

export function availableWalletFunds(balance: bigint, reserved: string) {
  const remaining = balance - BigInt(reserved);
  return remaining > 0n ? remaining : 0n;
}

export function blueLendPosition(
  funding: BlueFunding,
  source: Extract<LendSource, { type: "blue" }>,
  assets: bigint,
) {
  const position = funding.positions.find(
    (p) =>
      p.salt.toLowerCase() === source.salt.toLowerCase() &&
      p.blueMarketId.toLowerCase() === source.market.toLowerCase() &&
      p.callback.toLowerCase() === source.callback.toLowerCase(),
  );
  if (!position || assets <= 0n || assets > BigInt(position.availableToQuote))
    throw new Error(
      "Insufficient unreserved funds in the selected Blue deposit.",
    );
  return position;
}

export function blueFundingShortfall(
  cap: bigint,
  funding: Pick<BlueFunding, "withdrawable" | "reserved">,
) {
  const shortfall =
    cap + BigInt(funding.reserved) - BigInt(funding.withdrawable);
  return shortfall > 0n ? shortfall : 0n;
}

export function blueQuotableWithWallet(
  wallet: bigint,
  funding?: Pick<BlueFundingPosition, "withdrawable" | "reserved">,
) {
  const available =
    wallet +
    BigInt(funding?.withdrawable ?? 0) -
    BigInt(funding?.reserved ?? 0);
  return available > 0n ? available : 0n;
}

export function walletLimitFunds(
  wallet: bigint,
  position?: BlueFundingPosition,
) {
  const combined = blueQuotableWithWallet(wallet, position);
  const deposited = BigInt(position?.availableToQuote ?? 0);
  // A retry can publish a deposit rounded down by one base unit without
  // requiring another wallet transaction, even when the wallet is now empty.
  const reusable = deposited > 0n ? deposited + 1n : 0n;
  return combined > reusable ? combined : reusable;
}
