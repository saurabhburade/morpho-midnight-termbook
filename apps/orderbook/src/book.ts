import { type Address, type Hex, type PublicClient, parseAbiItem } from "viem";
import {
  CORE,
  TEMPLATE,
  USDC,
  WAD,
  WETH,
  type SignedQuote,
  allowance,
  balance,
  ceilDiv,
  digestQuote,
  indicatedApr,
  midnightAbi,
  oracleAbi,
  prices,
  productConfig,
  settle,
  tickPrice,
  unitsForCap,
} from "../../../packages/sdk/src/index.ts";
import type { QuoteStore } from "./store.ts";

type Snapshot = { blockNumber: bigint; timestamp: bigint; stale: boolean };
export type BookStatus =
  | "active"
  | "future"
  | "partially filled"
  | "exhausted"
  | "expired"
  | "cancelled"
  | "currently unfillable";

const min = (a: bigint, b: bigint) => (a < b ? a : b);
const fillEvent = parseAbiItem(
  "event Filled(bytes32 indexed digest, bytes32 indexed group, bytes32 indexed marketId, address maker, address taker, bool buy, uint32 tenor, uint256 maturity, uint128 units, uint256 buyerAssets, uint256 sellerAssets)",
);

export function compareQuotes(
  a: { unitPrice: bigint; id: Hex; buy: boolean },
  b: typeof a,
) {
  if (a.unitPrice === b.unitPrice) return a.id.localeCompare(b.id);
  return a.unitPrice > b.unitPrice === a.buy ? -1 : 1;
}

export function snapshotStale(timestamp: bigint, now: bigint, maxAge: bigint) {
  return now > timestamp + maxAge;
}

export class Book {
  readonly client: PublicClient;
  readonly product: Address;
  readonly store: QuoteStore;
  readonly fromBlock: bigint;
  readonly staleAfter: bigint;

  constructor(
    client: PublicClient,
    product: Address,
    store: QuoteStore,
    fromBlock: bigint,
    staleAfter = 120n,
  ) {
    this.client = client;
    this.product = product;
    this.store = store;
    this.fromBlock = fromBlock;
    this.staleAfter = staleAfter;
  }

  async snapshot(
    now = BigInt(Math.floor(Date.now() / 1000)),
  ): Promise<Snapshot> {
    const block = await this.client.getBlock({ blockTag: "latest" });
    return {
      blockNumber: block.number,
      timestamp: block.timestamp,
      stale: snapshotStale(block.timestamp, now, this.staleAfter),
    };
  }

  async publish(signed: SignedQuote) {
    const chainId = await this.client.getChainId();
    const id = await this.client.readContract({
      ...productConfig(this.product),
      functionName: "validateQuote",
      args: [signed.quote, signed.signature],
    });
    if (id !== digestQuote(chainId, this.product, signed.quote))
      throw new Error("Quote domain mismatch");
    return { id, created: await this.store.put(id, signed) };
  }

  async get(id: Hex) {
    const signed = await this.store.get(id);
    if (!signed) return null;
    const snapshot = await this.snapshot();
    const [state, fills] = await Promise.all([
      this.state(id, signed, snapshot),
      this.fills(id, snapshot.blockNumber),
    ]);
    return { id, signed, snapshot, state, fills };
  }

  async list(tenor: number, template: Hex) {
    const snapshot = await this.snapshot();
    const supported = await this.client.readContract({
      ...productConfig(this.product),
      functionName: "isTenorAllowed",
      args: [tenor],
      blockNumber: snapshot.blockNumber,
    });
    if (!supported || template !== TEMPLATE)
      throw new RangeError("Unsupported tenor or template");
    const entries = (await this.store.all()).filter(
      ({ signed: { quote } }) =>
        quote.tenor === tenor && quote.templateCommitment === template,
    );
    const rows = await Promise.all(
      entries.map(({ id, signed }) => this.state(id, signed, snapshot)),
    );
    return {
      snapshot,
      tenor,
      template,
      maturity: "execution time + tenor",
      bids: rows.filter((row) => row.buy).sort(compareQuotes),
      asks: rows.filter((row) => !row.buy).sort(compareQuotes),
    };
  }

  async state(id: Hex, { quote: q }: SignedQuote, snapshot: Snapshot) {
    const { blockNumber, timestamp } = snapshot;
    const product = { ...productConfig(this.product), blockNumber };
    const core = { address: CORE, abi: midnightAbi, blockNumber } as const;
    const makerToken = q.buy ? USDC : WETH;
    const makerSpender = q.buy ? CORE : this.product;
    const [statusResult, authorized, funds, approved, terms] =
      await Promise.all([
        this.client.readContract({
          ...product,
          functionName: "quoteStatus",
          args: [q],
        }),
        this.client.readContract({
          ...core,
          functionName: "isAuthorized",
          args: [q.maker, this.product],
        }),
        balance(this.client, makerToken, q.maker, blockNumber),
        allowance(this.client, makerToken, q.maker, makerSpender, blockNumber),
        this.client.readContract({
          ...product,
          functionName: "marketTerms",
          args: [q.tenor, timestamp],
        }),
      ]);
    const [digest, group, consumed, remaining, cancelled, posted] =
      statusResult;
    if (digest !== id)
      throw new Error(
        "Stored quote belongs to a different product or chain ID",
      );
    const p = prices(q.buy, q.tick, terms.settlementFee);
    const unitPrice = tickPrice(q.tick);
    const remainingCollateral = q.maxWeth - posted;
    const funding = min(funds, approved);
    const makerAssets = q.buy ? min(remaining, funding) : remaining;
    let estimatedUnits = min(
      (1n << 128n) - 1n,
      unitsForCap(makerAssets, q.buy ? p.buyer : p.seller, !q.buy),
    );
    if (!q.buy)
      estimatedUnits = min(
        estimatedUnits,
        (min(funding, remainingCollateral) * WAD) / q.wethPerUnitWad,
      );

    const sideAmounts = settle(
      q.buy,
      q.tick,
      terms.settlementFee,
      estimatedUnits,
    );
    let fundingStatus: string | null = null;
    if (!authorized) fundingStatus = "maker authorization missing";
    else if (q.tick % terms.tickSpacing !== 0)
      fundingStatus = "tick outside live grid";
    else if (terms.continuousFee > q.continuousFeeCap)
      fundingStatus = "continuous fee above cap";
    else if (!q.buy && remainingCollateral === 0n)
      fundingStatus = "collateral budget exhausted";
    else if (funding === 0n)
      fundingStatus = "maker allowance or balance missing";
    else if (sideAmounts.sellerAssets === 0n)
      fundingStatus = "dust at the current fee and funding";
    else if (terms.initialized) {
      const opposite = q.buy
        ? await this.client.readContract({
            ...core,
            functionName: "debt",
            args: [terms.marketId, q.maker],
          })
        : await this.client.readContract({
            ...core,
            functionName: "credit",
            args: [terms.marketId, q.maker],
          });
      if (opposite !== 0n)
        fundingStatus =
          "maker has an opposite position at the snapshot maturity";
    }
    if (!q.buy && !fundingStatus && !terms.initialized) {
      const market = await this.client.readContract({
        ...product,
        functionName: "canonicalMarket",
      });
      const collateral = market.collateralParams[1];
      try {
        const oraclePrice = await this.client.readContract({
          address: collateral.oracle,
          abi: oracleAbi,
          functionName: "price",
          blockNumber,
        });
        const plannedWeth = ceilDiv(estimatedUnits * q.wethPerUnitWad, WAD);
        const maxDebt =
          (((plannedWeth * oraclePrice) / 10n ** 36n) * collateral.lltv) / WAD;
        if (maxDebt < estimatedUnits)
          fundingStatus = "signed WETH is insufficient at the snapshot price";
      } catch {
        fundingStatus = "oracle price unavailable";
      }
    }

    let status: BookStatus = consumed > 0n ? "partially filled" : "active";
    if (cancelled) status = "cancelled";
    else if (remaining === 0n) status = "exhausted";
    else if (timestamp > q.expiry) status = "expired";
    else if (timestamp < q.start) status = "future";
    else if (fundingStatus) status = "currently unfillable";
    if (status !== "active" && status !== "partially filled")
      estimatedUnits = 0n;

    return {
      id,
      group,
      maker: q.maker,
      buy: q.buy,
      tick: q.tick,
      tenor: q.tenor,
      unitPrice,
      indicatedAprWad: indicatedApr(unitPrice, q.tenor),
      start: q.start,
      expiry: q.expiry,
      allowedTaker: q.allowedTaker,
      remaining,
      consumed,
      estimatedUnits,
      status,
      fundingStatus,
      funding,
      wethPosted: posted,
      remainingCollateral,
    };
  }

  async fills(id: Hex, toBlock: bigint) {
    const events = [];
    for (let start = this.fromBlock; start <= toBlock; start += 2000n) {
      const end = min(start + 1999n, toBlock);
      const logs = await this.client.getLogs({
        address: this.product,
        event: fillEvent,
        args: { digest: id },
        fromBlock: start,
        toBlock: end,
        strict: true,
      });
      events.push(
        ...logs.map(({ args, transactionHash, blockNumber, logIndex }) => ({
          ...args,
          transactionHash,
          blockNumber,
          logIndex,
          executionTimestamp: args.maturity - BigInt(args.tenor),
        })),
      );
    }
    return events;
  }
}
