import { indexer, type EvmEvent, type EvmOnEventContext } from "envio";
import { executionApy } from "../yield.ts";
import {
  fillId,
  marketId,
  productId,
  quoteId,
  walletMarketId,
} from "../ids.ts";

type ActivityTotals = {
  fillCount: bigint;
  totalUnits: bigint;
  totalBuyerAssets: bigint;
  totalSellerAssets: bigint;
  firstFillTimestamp: bigint;
  lastFillTimestamp: bigint;
};

type Execution =
  | EvmEvent<"TermProduct", "Filled">
  | EvmEvent<"TermProduct", "ExactAprFilled">;

async function recordExecution({
  event,
  context,
}: {
  event: Execution;
  context: EvmOnEventContext;
}) {
  const timestamp = BigInt(event.block.timestamp);
  const blockNumber = BigInt(event.block.number);
  const book = event.eventName === "Filled" ? event.params : undefined;
  const p =
    event.eventName === "Filled"
      ? event.params
      : {
          marketId: event.params.marketId,
          maturity: event.params.maturity,
          maker: event.params.lender,
          taker: event.params.borrower,
          buy: true,
          units: event.params.maturityAmount,
          buyerAssets: event.params.principal,
          sellerAssets: event.params.principal,
          tenor: event.params.maturity - timestamp,
        };
  const product = productId(event.srcAddress);
  const quote = quoteId(product, event.params.digest);
  const market = marketId(product, p.marketId);
  const id = fillId(product, event.transaction.hash, event.logIndex);
  const maker = p.maker.toLowerCase();
  const taker = p.taker.toLowerCase();
  const lender = p.buy ? maker : taker;
  const borrower = p.buy ? taker : maker;
  const tenor = BigInt(p.tenor);
  const [existingFill, previousProduct, previousQuote, previousMarket] =
    await Promise.all([
      book ? context.Fill.get(id) : context.ExactAprFill.get(id),
      context.Product.get(product),
      book ? context.QuoteActivity.get(quote) : undefined,
      context.MaturityMarket.get(market),
    ]);

  // All state stays in Envio entities so checkpoint/reorg rollback includes
  // aggregates. Replayed logs cannot increment the counters a second time.
  if (existingFill) return;

  const addTotals = (previous: ActivityTotals | undefined) => ({
    fillCount: (previous?.fillCount ?? 0n) + 1n,
    totalUnits: (previous?.totalUnits ?? 0n) + p.units,
    totalBuyerAssets: (previous?.totalBuyerAssets ?? 0n) + p.buyerAssets,
    totalSellerAssets: (previous?.totalSellerAssets ?? 0n) + p.sellerAssets,
    firstFillTimestamp: previous?.firstFillTimestamp ?? timestamp,
    lastFillTimestamp: timestamp,
  });

  context.Product.set({
    id: product,
    fillCount: (previousProduct?.fillCount ?? 0n) + 1n,
    firstFillTimestamp: previousProduct?.firstFillTimestamp ?? timestamp,
    lastFillTimestamp: timestamp,
    lastBlockNumber: blockNumber,
  });
  context.MaturityMarket.set({
    id: market,
    product_id: product,
    marketId: p.marketId.toLowerCase(),
    maturity: p.maturity,
    tenors: [...new Set([...(previousMarket?.tenors ?? []), tenor])],
    ...addTotals(previousMarket),
  });
  if (book) {
    const p = book;
    context.QuoteActivity.set({
      id: quote,
      product_id: product,
      digest: p.digest.toLowerCase(),
      tradingMarketId: p.tradingMarketId.toLowerCase(),
      policyHash: p.policyHash.toLowerCase(),
      group: p.group.toLowerCase(),
      maker,
      buy: p.buy,
      tenor,
      ...addTotals(previousQuote),
      totalMakerAssets:
        (previousQuote?.totalMakerAssets ?? 0n) +
        (p.buy ? p.buyerAssets : p.sellerAssets),
    });
    context.Fill.set({
      id,
      product_id: product,
      quote_id: quote,
      market_id: market,
      digest: p.digest.toLowerCase(),
      tradingMarketId: p.tradingMarketId.toLowerCase(),
      policyHash: p.policyHash.toLowerCase(),
      group: p.group.toLowerCase(),
      marketId: p.marketId.toLowerCase(),
      maker,
      taker,
      lender,
      borrower,
      buy: p.buy,
      tenor,
      maturity: p.maturity,
      units: p.units,
      buyerAssets: p.buyerAssets,
      sellerAssets: p.sellerAssets,
      executionTimestamp: timestamp,
      lendApy: executionApy(p.units, p.buyerAssets, Number(tenor)) ?? undefined,
      borrowApy:
        executionApy(p.units, p.sellerAssets, Number(tenor)) ?? undefined,
      blockNumber,
      blockHash: event.block.hash.toLowerCase(),
      transactionHash: event.transaction.hash.toLowerCase(),
      logIndex: event.logIndex,
    });
  } else {
    // No trading ID, policy or shared quote group is emitted for a full fill.
    context.ExactAprFill.set({
      id,
      product_id: product,
      market_id: market,
      digest: event.params.digest.toLowerCase(),
      marketId: p.marketId.toLowerCase(),
      lender,
      borrower,
      principal: p.buyerAssets,
      maturityAmount: p.units,
      tenor,
      maturity: p.maturity,
      executionTimestamp: timestamp,
      blockNumber,
      blockHash: event.block.hash.toLowerCase(),
      transactionHash: event.transaction.hash.toLowerCase(),
      logIndex: event.logIndex,
    });
  }

  await Promise.all(
    [...new Set([lender, borrower])].map(async (wallet) => {
      const id = walletMarketId(product, p.marketId, wallet);
      const previous = await context.WalletMarket.get(id);
      context.WalletMarket.set({
        id,
        product_id: product,
        market_id: market,
        wallet,
        marketId: p.marketId.toLowerCase(),
        maturity: p.maturity,
        fillCount: (previous?.fillCount ?? 0n) + 1n,
        lentUnits:
          (previous?.lentUnits ?? 0n) + (wallet === lender ? p.units : 0n),
        borrowedUnits:
          (previous?.borrowedUnits ?? 0n) +
          (wallet === borrower ? p.units : 0n),
        lentAssets:
          (previous?.lentAssets ?? 0n) +
          (wallet === lender ? p.buyerAssets : 0n),
        borrowedAssets:
          (previous?.borrowedAssets ?? 0n) +
          (wallet === borrower ? p.sellerAssets : 0n),
        firstFillTimestamp: previous?.firstFillTimestamp ?? timestamp,
        lastFillTimestamp: timestamp,
        lastBlockNumber: blockNumber,
      });
    }),
  );
}

indexer.onEvent({ contract: "TermProduct", event: "Filled" }, recordExecution);
indexer.onEvent(
  { contract: "TermProduct", event: "ExactAprFilled" },
  recordExecution,
);
