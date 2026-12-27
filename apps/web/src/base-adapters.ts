import type { Address, Hex } from "viem";
import type { Deployment } from "./market";
import type { Holding } from "./account-view";
import { compatiblePosition } from "./base-trading";
import {
  digestQuote,
  json,
  parseQuote,
  type Quote,
} from "../../../packages/sdk/src/quote.ts";

export type FundingAction =
  | { kind: "revoke" }
  | { kind: "recover"; salt: Hex; callback: Address }
  | { kind: "cancel-local"; quote: Quote }
  | { kind: "replenish"; quote: Quote; id: Hex };

function prefix(d: Deployment, account: Address) {
  return (
    ["term-v4", d.chainId, d.product, d.tradingMarketId, account]
      .join("/")
      .toLowerCase() + "/"
  );
}
// No signatures. Keep the callback salt even if signing or publication fails.
export function remember(d: Deployment, account: Address, item: Hex | Quote) {
  const key =
    typeof item === "string" ? item : digestQuote(d.chainId, d.product, item);
  localStorage.setItem(prefix(d, account) + key, json(item));
}
export function savedTerms(d: Deployment, account: Address) {
  const start = prefix(d, account);
  const salts = new Set<Hex>();
  const quotes: Quote[] = [];
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(start)) continue;
    try {
      const item = JSON.parse(localStorage.getItem(key) ?? "null");
      if (typeof item === "string") {
        if (/^0x[0-9a-f]{64}$/i.test(item) && key === start + item)
          salts.add(item as Hex);
        continue;
      }
      const q = parseQuote(item);
      if (
        q.policyHash === d.policyHash &&
        q.maker === account &&
        q.tradingMarketId === d.tradingMarketId &&
        key === start + digestQuote(d.chainId, d.product, q)
      )
        quotes.push(q);
    } catch {
      /* Ignore unrelated or malformed local records. */
    }
  }
  return { quotes, salts };
}
type Row = {
  id: Hex;
  openedAt: number;
  fixedApr?: number | null;
  principal?: string | null;
  maturity: number;
  loanToken: Address;
  credit: string;
  debt: string;
  collateral: { token: Address; assets: string }[];
};
export type Positions = {
  chainId: number;
  scope: "wallet" | "product";
  positions: Row[];
};
export function matchesPosition(d: Deployment, row: Row) {
  return (
    compatiblePosition(d, row.id, row.maturity) &&
    d.loanToken.toLowerCase() === row.loanToken.toLowerCase() &&
    row.collateral.every(
      (c) => c.token.toLowerCase() === d.wrappedCollateral.toLowerCase(),
    )
  );
}
export function liveHoldings(profile: Deployment, data?: Positions): Holding[] {
  if (data?.chainId !== profile.chainId) return [];
  return (data?.positions ?? [])
    .filter((row) => matchesPosition(profile, row))
    .map((row) => {
      const collateral = row.collateral.reduce(
        (sum, c) => sum + BigInt(c.assets),
        0n,
      );
      return {
        id: row.id,
        openedAt: row.openedAt,
        fixedApr: row.fixedApr,
        principal: row.principal == null ? null : BigInt(row.principal),
        maturity: row.maturity,
        side: BigInt(row.debt) || collateral ? "borrow" : "lend",
        credit: BigInt(row.credit),
        debt: BigInt(row.debt),
        collateral,
        redeemable: 0n,
      };
    });
}
