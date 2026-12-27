import {
  indexerHeaders,
  checkLocalBase,
  localBaseGraphql,
} from "./indexer-headers.ts";
import {
  rateHistory,
  marketRateSamples,
} from "../../../packages/sdk/src/rate-history.ts";
import {
  address,
  fixedHex,
  quotePrice,
  uint,
} from "../../../packages/sdk/src/index.ts";
import { executionApy } from "../../../packages/sdk/src/yield.ts";
import type { Book } from "./book.ts";

type IndexedFill = {
  tradingMarketId: string;
  policyHash: string;
  digest: string;
  group: string;
  marketId: string;
  maker: string;
  taker: string;
  buy: boolean;
  tenor: string;
  maturity: string;
  units: string;
  buyerAssets: string;
  sellerAssets: string;
  executionTimestamp: string;
  blockNumber: string;
  transactionHash: string;
  logIndex: number;
};

const query = `query History($chain: Int!, $product: String!, $trade:String!, $policyHash:String!, $tenor: numeric!, $from: numeric!, $to: numeric!, $offset: Int!) {
  Fill(where: {chainId: {_eq: $chain}, product_id: {_eq: $product}, tradingMarketId:{_eq:$trade},policyHash:{_eq:$policyHash}, tenor: {_eq: $tenor}, executionTimestamp: {_gte: $from, _lte: $to}}, order_by: [{blockNumber: asc}, {logIndex: asc}], limit: 1000, offset: $offset) {
    digest group marketId tradingMarketId policyHash maker taker buy tenor maturity units buyerAssets sellerAssets executionTimestamp blockNumber transactionHash logIndex
  }
}`;

async function indexedFills(
  url: string,
  book: Book,
  tenor: number,
  from: bigint,
  to: bigint,
) {
  const rows = [];
  for (let offset = 0; offset < 10_000; offset += 1000) {
    const response = await fetch(url, {
      method: "POST",
      headers: indexerHeaders(book.deployment.chainId, url),
      body: JSON.stringify({
        query,
        variables: {
          chain: book.deployment.chainId,
          product: book.product.toLowerCase(),
          trade: book.deployment.tradingMarketId,
          policyHash: book.deployment.policyHash,
          tenor: String(tenor),
          from: String(from),
          to: String(to),
          offset,
        },
      }),
      signal: AbortSignal.timeout(15_000),
      redirect: "error",
    });
    if (!response.ok) throw new Error("Indexer history unavailable");
    const payload = (await response.json()) as {
      data?: { Fill: IndexedFill[] };
      errors?: unknown[];
    };
    if (payload.errors?.length || !Array.isArray(payload.data?.Fill))
      throw new Error("Indexer history query failed");
    rows.push(
      ...payload.data.Fill.map((fill) => ({
        tradingMarketId: fixedHex(fill.tradingMarketId, 32),
        policyHash: fixedHex(fill.policyHash, 32),
        digest: fixedHex(fill.digest, 32),
        group: fixedHex(fill.group, 32),
        marketId: fixedHex(fill.marketId, 32),
        maker: address(fill.maker),
        taker: address(fill.taker),
        buy: fill.buy,
        tenor: Number(uint(fill.tenor, 32)),
        maturity: uint(fill.maturity, 256),
        units: uint(fill.units, 128),
        buyerAssets: uint(fill.buyerAssets, 256),
        sellerAssets: uint(fill.sellerAssets, 256),
        executionTimestamp: uint(fill.executionTimestamp, 64),
        blockNumber: uint(fill.blockNumber, 64),
        transactionHash: fixedHex(fill.transactionHash, 32),
        logIndex: Number(uint(fill.logIndex, 32)),
      })),
    );
    if (payload.data.Fill.length < 1000) return rows;
  }
  throw new RangeError("History exceeds 10,000 fills; use a shorter window");
}

export async function productHistory(
  book: Book,
  tenor: number,
  window: number,
  indexerUrl?: string,
  includePublications = true,
) {
  if (!book.deployment.tenors.includes(tenor))
    throw new RangeError("Unsupported tenor");
  if (!Number.isSafeInteger(window) || window < 60 || window > 180 * 86_400)
    throw new RangeError("History window must be 60 seconds to 180 days");
  const snapshot = await book.snapshot();
  const start =
    snapshot.timestamp > BigInt(window)
      ? snapshot.timestamp - BigInt(window)
      : 0n;
  let source = "rpc";
  async function loadFills() {
    if (indexerUrl) {
      try {
        await checkLocalBase(
          indexerUrl,
          book.deployment.chainId,
          book.fromBlock,
          snapshot.blockNumber,
        );
        const indexed = await indexedFills(
          indexerUrl,
          book,
          tenor,
          start,
          snapshot.timestamp,
        );
        source = "envio";
        return indexed;
      } catch (error) {
        if (indexerUrl !== localBaseGraphql || book.deployment.chainId !== 8453)
          throw error;
      }
    }
    return book.fills(undefined, snapshot.blockNumber);
  }
  const [fills, quotes] = await Promise.all([
    loadFills(),
    includePublications ? book.store.all() : [],
  ]);
  return {
    source,
    chainId: book.deployment.chainId,
    product: book.product,
    tradingMarketId: book.deployment.tradingMarketId,
    tenor,
    start,
    end: snapshot.timestamp,
    snapshot,
    publications: quotes
      .flatMap(({ id, signed: { quote }, publication }) =>
        publication &&
        quote.tradingMarketId === book.deployment.tradingMarketId &&
        quote.policyHash === book.deployment.policyHash &&
        quote.tenor === tenor &&
        publication.timestamp >= start &&
        publication.timestamp <= snapshot.timestamp
          ? [
              {
                id,
                maker: quote.maker,
                buy: quote.buy,
                maxAssets: quote.maxAssets,
                tick: quote.tick,
                timestamp: publication.timestamp,
                receivedAt: publication.receivedAt,
                blockNumber: publication.blockNumber,
                quotedApy: executionApy(
                  10n ** 18n,
                  quotePrice(quote.tick, tenor),
                  tenor,
                ),
              },
            ]
          : [],
      )
      .sort((a, b) =>
        a.timestamp < b.timestamp
          ? -1
          : a.timestamp > b.timestamp
            ? 1
            : a.id.localeCompare(b.id),
      ),
    fills: fills
      .filter(
        (fill) =>
          fill.tradingMarketId === book.deployment.tradingMarketId &&
          fill.policyHash === book.deployment.policyHash &&
          fill.tenor === tenor &&
          fill.executionTimestamp >= start &&
          fill.executionTimestamp <= snapshot.timestamp &&
          fill.blockNumber <= snapshot.blockNumber,
      )
      .sort((a, b) =>
        a.blockNumber < b.blockNumber
          ? -1
          : a.blockNumber > b.blockNumber
            ? 1
            : a.logIndex - b.logIndex,
      )
      .map((fill) => ({
        ...fill,
        lendApy: executionApy(fill.units, fill.buyerAssets, tenor),
        borrowApy: executionApy(fill.units, fill.sellerAssets, tenor),
      })),
  };
}

export function chartSeries(
  history: {
    end: string | bigint;
    source: string;
    fills: {
      buy: boolean;
      executionTimestamp: string | bigint;
      units: string | bigint;
      buyerAssets: string | bigint;
      sellerAssets: string | bigint;
    }[];
  },
  tenor: number,
  window: number,
  interval: number,
) {
  const trades = history.fills.map((fill) => ({
    event_type: fill.buy ? "lend" : "borrow",
    created_at: Number(fill.executionTimestamp),
    maturity: Number(fill.executionTimestamp) + tenor,
    data: {
      units: String(fill.units),
      assets: String(fill.buy ? fill.buyerAssets : fill.sellerAssets),
    },
  }));
  const bars = rateHistory(trades, Number(history.end), {
    interval,
    window,
    lastExecuted: true,
  });
  return {
    ...bars,
    source: history.source,
    tenor,
    window,
    interval,
    samples: marketRateSamples(bars, interval, true),
  };
}

export async function productChart(
  book: Book,
  tenor: number,
  window: number,
  interval: number,
) {
  if (interval < 60 || interval > window || window > interval * 2000)
    throw new RangeError("Expected 1 to 2000 intervals of at least a minute");
  const history = await productHistory(
    book,
    tenor,
    window,
    book.indexerUrl ?? process.env.INDEXER_URL,
    false,
  );
  return chartSeries(history, tenor, window, interval);
}
