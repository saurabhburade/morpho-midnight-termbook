import type { Address } from "viem";
import {
  address,
  fixedHex,
  position,
  uint,
  WAD,
} from "../../../packages/sdk/src/index.ts";
import type { PositionSource } from "./position-metadata.ts";
import { indexedPositionMetadata } from "./position-metadata.ts";

type RestPosition = {
  chain_id: number;
  user_address: string;
  market_id: string;
  loan_token: string;
  maturity: number;
  created_at: number;
  cost_basis?: string | null;
  effective_apr?: number | null;
  credit: string;
  debt: string;
  collaterals: { token: string; amount: string }[];
};

async function morphoPositions(wallet: Address, chainId: number) {
  const rows = [];
  const params = new URLSearchParams({
    chain_ids: String(chainId),
    active_only: "false",
    sort_by: "created_at",
    sort_direction: "desc",
    limit: "100",
  });
  const cursors = new Set<string>();
  const signal = AbortSignal.timeout(10000);
  for (;;) {
    const response = await fetch(
      `https://api.morpho.org/v0/midnight/users/${wallet}/positions?${params}`,
      { signal, redirect: "error" },
    );
    if (!response.ok) throw new Error("Morpho positions unavailable");
    const page = (await response.json()) as {
      data: RestPosition[];
      cursor: string | null;
    };
    for (const row of page.data) {
      if (
        row.chain_id !== chainId ||
        address(row.user_address) !== address(wallet)
      )
        throw new Error("Position scope mismatch");
      const credit = uint(row.credit, 256);
      const debt = uint(row.debt, 256);
      rows.push({
        id: fixedHex(row.market_id, 32),
        loanToken: address(row.loan_token),
        maturity: Number(uint(row.maturity, 53)),
        openedAt: Number(uint(row.created_at, 53)),
        principal:
          (debt || credit) && row.cost_basis != null
            ? uint(row.cost_basis, 256) / WAD
            : null,
        fixedApr:
          typeof row.effective_apr === "number" &&
          Number.isFinite(row.effective_apr)
            ? row.effective_apr * 100
            : null,
        credit,
        debt,
        collateral: row.collaterals.map((c) => ({
          token: address(c.token),
          assets: uint(c.amount, 256),
        })),
      });
    }
    if (page.cursor === null) return rows;
    if (
      typeof page.cursor !== "string" ||
      !page.cursor ||
      cursors.has(page.cursor)
    )
      throw new Error("Invalid position cursor");
    cursors.add(page.cursor);
    params.set("cursor", page.cursor);
  }
}

async function productPositions(book: PositionSource, wallet: Address) {
  if (!(book.indexerUrl ?? process.env.INDEXER_URL))
    throw new Error("Position index unavailable");
  const snapshot = await book.snapshot();
  if (snapshot.stale) throw new Error("Stale chain");
  const markets = await indexedPositionMetadata(
    book,
    wallet,
    snapshot.blockNumber,
  );
  const rows = [];
  for (const [id, { openedAt, lend, borrow }] of markets) {
    const current = await position(
      book.client,
      id,
      wallet,
      snapshot.blockNumber,
      book.deployment.core,
    );
    const collateral = current.collateral.filter((c) => c.assets > 0n);
    if (!current.credit && !current.debt && !collateral.length) continue;
    const fill = current.debt ? borrow : lend;
    const units = current.debt || current.credit;
    rows.push({
      id,
      loanToken: current.market.loanToken,
      maturity: Number(current.market.maturity),
      openedAt: Number(openedAt),
      principal: units > 0n && fill?.units === units ? fill.assets : null,
      fixedApr: fill && units > 0n && units <= fill.units ? fill.apr : null,
      credit: current.credit,
      debt: current.debt,
      collateral,
    });
  }
  return rows;
}

export async function livePositions(
  chainId: number,
  wallet: Address,
  book?: PositionSource,
) {
  if (
    (chainId !== 8453 && chainId !== 1) ||
    (book && book.deployment.chainId !== chainId)
  )
    throw new RangeError("Invalid wallet chain");
  let source = "morpho";
  const rows = await morphoPositions(wallet, chainId).catch(() => {
    if (!book) throw new Error("Wallet positions unavailable");
    source = "envio";
    return productPositions(book, wallet);
  });
  return {
    chainId,
    source,
    scope: source === "envio" ? "product" : "wallet",
    product: source === "envio" ? book?.product : undefined,
    positions: rows.sort((a, b) => b.openedAt - a.openedAt),
  };
}
