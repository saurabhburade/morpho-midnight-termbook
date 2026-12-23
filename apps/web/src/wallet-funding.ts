import { request } from "./market.ts";

export type WalletFunding = {
  snapshot: { blockNumber: string; timestamp: string; stale: boolean };
  token: string;
  spender: string;
  reserved: string;
  balanceReserved: string;
  balance: string;
  allowance: string;
  availableToQuote: string;
};

export async function readWalletFunding(
  deployment: string,
  wallet: string,
  buy = false,
  signal?: AbortSignal,
) {
  const funding = await request<WalletFunding>(
    `/reserved?${new URLSearchParams({ deployment, wallet, side: buy ? "bid" : "ask" })}`,
    { signal },
  );
  if (
    !funding.snapshot ||
    funding.snapshot.stale ||
    ![
      funding.reserved,
      funding.balanceReserved,
      funding.balance,
      funding.allowance,
      funding.availableToQuote,
    ].every((v) => typeof v === "string" && /^\d+$/.test(v)) ||
    typeof funding.token !== "string" ||
    typeof funding.spender !== "string"
  )
    throw new Error(
      "Wallet collateral funding unavailable. Refresh and try again.",
    );
  return funding;
}

export function collateralRequirement(funding: WalletFunding, needed: bigint) {
  if (needed > BigInt(funding.availableToQuote))
    throw new Error(
      `Insufficient unreserved wallet collateral. Committed: ${funding.balanceReserved}; available: ${funding.availableToQuote}; new: ${needed} (token units).`,
    );
  return BigInt(funding.reserved) + needed;
}
