import { executionApr } from "../../../packages/sdk/src/yield.ts";
import { DAY, type Deployment } from "./market";

type Position = {
  id: string;
  side: "lend" | "borrow";
  openedAt: number;
  credit: string;
  debt: string;
  fixedApr?: number | null;
  principal?: string | null;
};

type Fill = {
  marketId: string;
  maker: string;
  taker: string;
  buy: boolean;
  tenor: number;
  executionTimestamp: string;
  units: string;
  buyerAssets: string;
  sellerAssets: string;
};

type History = {
  source: string;
  chainId: number;
  product: string;
  tradingMarketId: string;
  start: string;
  snapshot: { blockNumber: string };
  fills: Fill[];
};

// A running fork gateway can predate changes to the web app's position fields.
export async function forkPositionMetadata(
  response: Response,
  url: URL,
  signal: AbortSignal,
) {
  const deploymentId = url.searchParams.get("deployment");
  const wallet = url.searchParams.get("wallet")?.toLowerCase();
  if (!deploymentId || !wallet) return;

  const rows = (await response.clone().json()) as Position[];
  const missing = (row: Position) =>
    (row.principal === undefined || row.fixedApr === undefined) &&
    BigInt(row.side === "lend" ? row.credit : row.debt) > 0n;
  if (!rows.some(missing)) return;

  const options = { signal, cache: "no-store", redirect: "error" } as const;
  const registry = await fetch(
    new URL("/deployments?chainId=31337", url),
    options,
  );
  if (!registry.ok) return;
  const deployment = ((await registry.json()) as Deployment[]).find(
    (row) => row.chainId === 31337 && row.id === deploymentId,
  );
  if (!deployment?.tenors.length) return;

  const histories = await Promise.all(
    deployment.tenors.map(async (tenor) => {
      const target = new URL("/history", url);
      target.search = new URLSearchParams({
        deployment: deploymentId,
        tenor: String(tenor),
        window: String(180 * DAY),
      }).toString();
      const result = await fetch(target, options);
      if (!result.ok) throw new Error("Fork fill history unavailable");
      return (await result.json()) as History;
    }),
  );
  const block = histories[0].snapshot.blockNumber;
  if (
    histories.some(
      (history) =>
        history.source !== "rpc" ||
        history.chainId !== deployment.chainId ||
        history.product !== deployment.product ||
        history.tradingMarketId !== deployment.tradingMarketId ||
        history.snapshot.blockNumber !== block,
    )
  )
    return;

  const oldest = Math.max(...histories.map((history) => Number(history.start)));
  const byMarket = new Map<string, Fill | null>();
  for (const { fills } of histories) {
    for (const fill of fills) {
      if (
        fill.maker.toLowerCase() !== wallet &&
        fill.taker.toLowerCase() !== wallet
      )
        continue;
      byMarket.set(fill.marketId, byMarket.has(fill.marketId) ? null : fill);
    }
  }

  return rows.map((row) => {
    if (!missing(row) || row.openedAt < oldest) return row;
    const fill = byMarket.get(row.id);
    if (!fill || Number(fill.executionTimestamp) !== row.openedAt) return row;
    const isLender = (fill.maker.toLowerCase() === wallet) === fill.buy;
    if (isLender !== (row.side === "lend")) return row;
    const units = BigInt(isLender ? row.credit : row.debt);
    const fillUnits = BigInt(fill.units);
    if (units > fillUnits) return row;
    const assets = isLender ? fill.buyerAssets : fill.sellerAssets;
    return {
      ...row,
      principal:
        row.principal === undefined && units === fillUnits
          ? assets
          : row.principal,
      fixedApr:
        row.fixedApr === undefined
          ? executionApr(fillUnits, BigInt(assets), fill.tenor)
          : row.fixedApr,
    };
  });
}
