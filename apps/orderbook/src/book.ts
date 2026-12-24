import { indexedPositionOpenings } from "./position-metadata.ts";
import {
  type Address,
  type Hex,
  type PublicClient,
  parseAbiItem,
  zeroAddress,
} from "viem";
import {
  type Deployment,
  NO_BLUE_MARKET,
  ORACLE_PRICE_SCALE,
  WAD,
  type SignedQuote,
  allowance,
  balance,
  ceilDiv,
  digestQuote,
  indicatedApr,
  midnightAbi,
  oracleAbi,
  position,
  prices,
  previewMarketTerms,
  productConfig,
  settle,
  tickPrice,
  unitsForCap,
} from "../../../packages/sdk/src/index.ts";
import type { QuoteRepository } from "./store.ts";
import { blueReservations, withBlueFundingLock } from "./blue-reservations.ts";

import {
  walletReservations,
  withWalletFundingLock,
} from "./wallet-reservations.ts";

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
const askEvent = parseAbiItem(
  "event AskMatched(bytes32 indexed askDigest, bytes32 indexed bidDigest, bytes32 indexed marketId, uint128 units, uint256 buyerAssets, uint256 sellerAssets)",
);
const fillEvent = parseAbiItem(
  "event Filled(bytes32 indexed digest, bytes32 indexed group, bytes32 indexed marketId, bytes32 tradingMarketId, bytes32 policyHash, address maker, address taker, bool buy, uint32 tenor, uint256 maturity, uint128 units, uint256 buyerAssets, uint256 sellerAssets)",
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
  readonly deployment: Deployment;

  get product(): Address {
    return this.deployment.product;
  }
  readonly store: QuoteRepository;
  readonly fromBlock: bigint;
  readonly staleAfter: bigint;
  readonly indexerUrl?: string;

  constructor(
    client: PublicClient,
    deployment: Deployment,
    store: QuoteRepository,
    fromBlock: bigint,
    staleAfter = 120n,
    indexerUrl?: string,
  ) {
    this.client = client;
    this.deployment = deployment;
    this.store = store;
    this.fromBlock = fromBlock;
    this.staleAfter = staleAfter;
    this.indexerUrl = indexerUrl;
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

  async publish(signed: SignedQuote, books: readonly Book[] = [this]) {
    if (
      signed.quote.tradingMarketId !== this.deployment.tradingMarketId ||
      signed.quote.policyHash !== this.deployment.policyHash
    )
      throw new RangeError("Quote market mismatch");
    const publish = async () => {
      const { chainId } = this.deployment;
      const product = productConfig(this.product);
      let snapshot = await this.snapshot();
      const id = await this.client.readContract({
        ...product,
        functionName: "validateQuote",
        args: [signed.quote, signed.signature],
        blockNumber: snapshot.blockNumber,
      });
      if (id !== digestQuote(chainId, this.product, signed.quote))
        throw new Error("Quote domain mismatch");
      // Replays remain idempotent even after fills or funding withdrawals.
      if (await this.store.get(id)) return { id, created: false };
      if (
        !signed.quote.lockCollateral &&
        signed.quote.blueMarketId === NO_BLUE_MARKET
      ) {
        for (let attempt = 0; ; attempt++) {
          const q = signed.quote;
          const funding = await walletReservations(
            this,
            books,
            q.maker,
            q.buy,
            snapshot,
            id,
          );
          const [, , , remaining, cancelled, posted] =
            await this.client.readContract({
              ...product,
              functionName: "quoteStatus",
              args: [q],
              blockNumber: snapshot.blockNumber,
            });
          if (cancelled || !remaining || q.expiry < snapshot.timestamp)
            throw new RangeError("Quote is closed or expired");
          const needed = q.buy ? remaining : q.maxCollateral - posted;
          if (funding.balance < funding.balanceReserved + needed)
            throw new RangeError(
              "Insufficient unreserved wallet collateral for this borrow quote. Refresh funding and reduce collateral.",
            );
          if (funding.allowance < funding.reserved + needed)
            throw new RangeError(
              "Collateral allowance is below the aggregate quote requirement. Refresh funding and approve again.",
            );
          const latest = await this.snapshot();
          if (latest.stale) throw new Error("Chain snapshot is stale");
          if (
            latest.blockNumber === snapshot.blockNumber &&
            latest.timestamp === snapshot.timestamp
          )
            break;
          if (attempt >= 2)
            throw new Error(
              "Chain changed during funding checks. Refresh and try again.",
            );
          snapshot = latest;
        }
      }
      if (snapshot.stale) throw new Error("Chain snapshot is stale");
      if (signed.quote.lockCollateral) {
        const q = signed.quote;
        const [[, , , remaining, cancelled, posted], escrow] =
          await Promise.all([
            this.client.readContract({
              ...product,
              functionName: "quoteStatus",
              args: [q],
              blockNumber: snapshot.blockNumber,
            }),
            this.client.readContract({
              ...product,
              functionName: "collateralEscrow",
              args: [id],
              blockNumber: snapshot.blockNumber,
            }),
          ]);
        if (cancelled || !remaining || q.expiry < snapshot.timestamp)
          throw new RangeError("Quote is closed or expired");
        if (escrow < q.maxCollateral - posted)
          throw new RangeError(
            "Locked borrow quote must be fully funded in escrow before publication",
          );
      }
      if (signed.quote.blueMarketId !== NO_BLUE_MARKET) {
        const funding = await blueReservations(
          this,
          books,
          signed.quote.maker,
          signed.quote.blueMarketId,
          signed.quote.salt,
          signed.quote.tenor,
          snapshot,
        );
        const [, , , remaining, cancelled] = await this.client.readContract({
          ...product,
          functionName: "quoteStatus",
          args: [signed.quote],
          blockNumber: snapshot.blockNumber,
        });
        if (cancelled || !remaining || signed.quote.expiry < snapshot.timestamp)
          throw new RangeError("Quote is closed or expired");
        if (remaining > funding.availableToQuote)
          throw new RangeError("Insufficient unreserved Morpho Blue funds");
      }
      return {
        id,
        created: await this.store.put(id, signed, {
          receivedAt: BigInt(Math.floor(Date.now() / 1000)),
          blockNumber: snapshot.blockNumber,
          timestamp: snapshot.timestamp,
        }),
      };
    };
    return signed.quote.blueMarketId === NO_BLUE_MARKET
      ? withWalletFundingLock(this, signed.quote, publish)
      : withBlueFundingLock(this, signed.quote, publish);
  }

  async reserved(wallet: Address, buy: boolean) {
    const snapshot = await this.snapshot();
    const entries = (await this.store.active(snapshot.timestamp)).filter(
      ({ signed: { quote: q } }) =>
        q.maker.toLowerCase() === wallet.toLowerCase() &&
        q.buy === buy &&
        q.expiry >= snapshot.timestamp &&
        q.blueMarketId === NO_BLUE_MARKET &&
        !q.lockCollateral,
    );
    const amounts = await Promise.all(
      entries.map(async ({ signed: { quote } }) => {
        const [, , , remaining, cancelled, posted] =
          await this.client.readContract({
            ...productConfig(this.product),
            functionName: "quoteStatus",
            args: [quote],
            blockNumber: snapshot.blockNumber,
          });
        if (cancelled || !remaining) return 0n;
        return buy ? remaining : quote.maxCollateral - posted;
      }),
    );
    return amounts.reduce((sum, amount) => sum + amount, 0n);
  }

  async get(id: Hex) {
    const signed = await this.store.get(id);
    if (!signed) return null;
    const snapshot = await this.snapshot();
    const [state, fills] = await Promise.all([
      this.state(id, signed, snapshot),
      this.fills(id, snapshot.blockNumber, !signed.quote.buy),
    ]);
    return {
      id,
      chainId: this.deployment.chainId,
      product: this.product,
      signed,
      snapshot,
      state,
      fills: fills.map((fill) =>
        fill.digest === id
          ? fill
          : {
              ...fill,
              digest: id,
              group: state.group,
              buy: false,
              maker: fill.taker,
              taker: fill.maker,
            },
      ),
    };
  }

  // Validate candidates only as needed for a confirmation, at one fresh block.
  // Temporary funding failures are derived state, never permanent cancellation.
  async reviewFill(id: Hex, taker: Address, units: bigint, assets: bigint) {
    if (units <= 0n || assets <= 0n)
      throw new RangeError("Invalid fill amount");
    const original = await this.store.get(id);
    if (!original) throw new RangeError("Unknown quote");
    const snapshot = await this.snapshot();
    if (snapshot.stale) throw new Error("Stale order book");
    const q = original.quote;
    const candidates = (await this.store.active(snapshot.timestamp))
      .filter(
        ({ signed: { quote } }) =>
          quote.buy === q.buy &&
          quote.tenor === q.tenor &&
          quote.tradingMarketId === this.deployment.tradingMarketId &&
          quote.policyHash === this.deployment.policyHash &&
          quote.start <= snapshot.timestamp &&
          quote.expiry >= snapshot.timestamp &&
          quote.maker.toLowerCase() !== taker.toLowerCase() &&
          (quote.allowedTaker === zeroAddress ||
            quote.allowedTaker.toLowerCase() === taker.toLowerCase()),
      )
      .sort((a, b) =>
        compareQuotes(
          { id: a.id, buy: q.buy, unitPrice: tickPrice(a.signed.quote.tick) },
          { id: b.id, buy: q.buy, unitPrice: tickPrice(b.signed.quote.tick) },
        ),
      );
    const checked = [];
    for (const candidate of candidates) {
      // RPC failures propagate: an unavailable read is not proof of invalidity.
      const row = await this.state(candidate.id, candidate.signed, snapshot);
      checked.push(row);
      if (row.status !== "active" && row.status !== "partially filled")
        continue;
      const net = row.unitPrice - row.settlementFee;
      const requested = q.buy && net > 0n ? ceilDiv(assets * WAD, net) : units;
      if (requested <= 0n || requested > row.estimatedUnits) continue;
      const settlement = settle(q.buy, row.tick, row.settlementFee, requested);
      const payment = q.buy ? settlement.sellerAssets : settlement.buyerAssets;
      if (payment <= 0n) continue;
      const price = q.buy
        ? await this.readCollateralPrice(snapshot.blockNumber)
        : null;
      const collateralPricing =
        price === null
          ? null
          : {
              price,
              lltv: this.deployment.market.collateralParams[
                this.deployment.wrappedIndex
              ].lltv,
            };
      return {
        snapshot,
        collateralPricing,
        checked,
        match: { row, units: requested, assets: payment },
      };
    }
    return { snapshot, checked, match: null };
  }

  async list(tenor: number, policyHash: Hex) {
    const snapshot = await this.snapshot();
    const supported = await this.client.readContract({
      ...productConfig(this.product),
      functionName: "isTenorAllowed",
      args: [tenor],
      blockNumber: snapshot.blockNumber,
    });
    if (!supported || policyHash !== this.deployment.policyHash)
      throw new RangeError("Unsupported tenor or policyHash");
    const entries = (await this.store.active(snapshot.timestamp)).filter(
      ({ signed: { quote } }) =>
        quote.tradingMarketId === this.deployment.tradingMarketId &&
        quote.tenor === tenor &&
        quote.policyHash === policyHash,
    );
    const collateralPrice = this.readCollateralPrice(snapshot.blockNumber);
    const [rows, price] = await Promise.all([
      Promise.all(
        entries.map(async ({ id, signed, publication }) => ({
          ...(await this.state(id, signed, snapshot, collateralPrice)),
          publishedBlock: publication?.blockNumber ?? 0n,
          receivedAt: publication?.receivedAt ?? 0n,
        })),
      ),
      collateralPrice,
    ]);
    return {
      snapshot,
      collateralPricing:
        price === null
          ? null
          : {
              price,
              lltv: this.deployment.market.collateralParams[
                this.deployment.wrappedIndex
              ].lltv,
            },
      chainId: this.deployment.chainId,
      product: this.product,
      loanSymbol: this.deployment.loanSymbol,
      loanDecimals: this.deployment.loanDecimals,
      tenor,
      tradingMarketId: this.deployment.tradingMarketId,
      policyHash,
      maturity: "execution time + tenor",
      bids: rows.filter((row) => row.buy).sort(compareQuotes),
      asks: rows.filter((row) => !row.buy).sort(compareQuotes),
    };
  }

  private readCollateralPrice(blockNumber: bigint) {
    const { market, wrappedIndex } = this.deployment;
    return this.client
      .readContract({
        address: market.collateralParams[wrappedIndex].oracle,
        abi: oracleAbi,
        functionName: "price",
        blockNumber,
      })
      .catch(() => null);
  }

  async state(
    id: Hex,
    { quote: q }: SignedQuote,
    snapshot: Snapshot,
    collateralPrice?: Promise<bigint | null>,
  ) {
    const { blockNumber, timestamp } = snapshot;
    const product = { ...productConfig(this.product), blockNumber };
    const deployment = this.deployment;
    const core = {
      address: deployment.core,
      abi: midnightAbi,
      blockNumber,
    } as const;
    const makerToken = q.buy ? deployment.market.loanToken : deployment.wrapped;
    const makerSpender = q.buy ? deployment.core : this.product;
    const blueFunded = q.blueMarketId !== NO_BLUE_MARKET;
    const fundingRead = q.lockCollateral
      ? this.client
          .readContract({
            ...product,
            functionName: "collateralEscrow",
            args: [id],
          })
          .then((assets) => ({ callback: null, assets }))
      : blueFunded
        ? this.client
            .readContract({
              ...product,
              functionName: "blueBidCapacity",
              args: [q, timestamp],
            })
            .then(([callback, assets]) => ({ callback, assets }))
            .catch(() => null)
        : Promise.all([
            balance(this.client, makerToken, q.maker, blockNumber),
            allowance(
              this.client,
              makerToken,
              q.maker,
              makerSpender,
              blockNumber,
            ),
          ]).then(([funds, approved]) => ({
            callback: null,
            assets: min(funds, approved),
          }));
    const [statusResult, authorized, fundingResult, terms] = await Promise.all([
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
      fundingRead,
      previewMarketTerms(
        this.client,
        this.product,
        q.tradingMarketId,
        q.tenor,
        timestamp,
        blockNumber,
      ),
    ]);
    const [digest, group, consumed, remaining, cancelled, posted] =
      statusResult;
    if (digest !== id)
      throw new Error(
        "Stored quote belongs to a different product or chain ID",
      );
    const p = prices(q.buy, q.tick, terms.settlementFee);
    const unitPrice = tickPrice(q.tick);
    const remainingCollateral = q.maxCollateral - posted;
    const funding = fundingResult?.assets ?? 0n;
    const makerAssets = q.buy ? min(remaining, funding) : remaining;
    let estimatedUnits = min(
      (1n << 128n) - 1n,
      unitsForCap(makerAssets, q.buy ? p.buyer : p.seller, !q.buy),
    );
    if (!q.buy)
      estimatedUnits = min(
        estimatedUnits,
        (min(funding, remainingCollateral) * WAD) / q.collateralPerUnitWad,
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
    else if (fundingResult === null) fundingStatus = "Blue funding unavailable";
    else if (funding === 0n)
      fundingStatus = blueFunded
        ? "no withdrawable Blue liquidity"
        : q.lockCollateral
          ? "quote collateral escrow missing"
          : "maker allowance or balance missing";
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
      const collateral =
        deployment.market.collateralParams[deployment.wrappedIndex];
      const oraclePrice = await (collateralPrice ??
        this.readCollateralPrice(blockNumber));
      if (oraclePrice === null) {
        fundingStatus = "oracle price unavailable";
      } else {
        const plannedWeth = ceilDiv(
          estimatedUnits * q.collateralPerUnitWad,
          WAD,
        );
        const maxDebt =
          (((plannedWeth * oraclePrice) / ORACLE_PRICE_SCALE) *
            collateral.lltv) /
          WAD;
        if (maxDebt < estimatedUnits)
          fundingStatus =
            "signed collateral is insufficient at the snapshot price";
      }
    }

    let status: BookStatus =
      remaining < q.maxAssets ? "partially filled" : "active";
    if (cancelled) status = "cancelled";
    else if (timestamp > q.expiry) status = "expired";
    else if (remaining === 0n) status = "exhausted";
    else if (timestamp < q.start) status = "future";
    else if (fundingStatus) status = "currently unfillable";
    if (
      status === "cancelled" ||
      status === "expired" ||
      status === "exhausted"
    )
      fundingStatus = null;
    if (status !== "active" && status !== "partially filled")
      estimatedUnits = 0n;

    return {
      id,
      group,
      maker: q.maker,
      buy: q.buy,
      revolving: q.revolving,
      tick: q.tick,
      tenor: q.tenor,
      unitPrice,
      settlementFee: terms.settlementFee,
      continuousFeeCap: q.continuousFeeCap,
      indicatedAprWad: indicatedApr(unitPrice, q.tenor),
      start: q.start,
      expiry: q.expiry,
      allowedTaker: q.allowedTaker,
      remaining,
      maxAssets: q.maxAssets,
      maxCollateral: q.maxCollateral,
      collateralPerUnitWad: q.collateralPerUnitWad,
      consumed,
      estimatedUnits,
      status,
      fundingStatus,
      lockCollateral: q.lockCollateral,
      blueMarketId: blueFunded ? q.blueMarketId : null,
      fundingSource: blueFunded
        ? "blue"
        : q.buy
          ? "wallet"
          : q.lockCollateral
            ? "escrow"
            : "collateral",
      fundingCallback: fundingResult?.callback ?? null,
      funding,
      collateralPosted: posted,
      remainingCollateral,
      collateralUnits:
        !q.buy && estimatedUnits > 0n
          ? (min(funding, remainingCollateral) * WAD) / q.collateralPerUnitWad
          : 0n,
      availableAssets:
        estimatedUnits === 0n
          ? 0n
          : q.buy
            ? sideAmounts.buyerAssets
            : sideAmounts.sellerAssets,
    };
  }

  async positions(wallet: Address) {
    const { blockNumber } = await this.snapshot();
    // Indexer WalletMarket persists first observed fill time for both parties.
    // RPC logs cover index lag or an unavailable local indexer, using block time.
    const indexed = await indexedPositionOpenings(
      this,
      wallet,
      blockNumber,
    ).catch(() => new Map<Hex, bigint>());
    const timestamps = new Map<bigint, bigint>();
    const markets = new Map<
      Hex,
      { side: "lend" | "borrow"; openedAt: bigint }
    >();
    for (const {
      marketId,
      maker,
      taker,
      buy,
      blockNumber: fillBlock,
    } of await this.fills(undefined, blockNumber)) {
      if (
        maker.toLowerCase() === wallet.toLowerCase() ||
        taker.toLowerCase() === wallet.toLowerCase()
      ) {
        let executionTimestamp = timestamps.get(fillBlock);
        if (executionTimestamp === undefined) {
          executionTimestamp = (
            await this.client.getBlock({ blockNumber: fillBlock })
          ).timestamp;
          timestamps.set(fillBlock, executionTimestamp);
        }
        const indexedOpening = indexed.get(marketId);
        if (indexedOpening !== undefined && indexedOpening < executionTimestamp)
          executionTimestamp = indexedOpening;
        const previous = markets.get(marketId);
        markets.set(marketId, {
          side:
            (maker.toLowerCase() === wallet.toLowerCase()) === buy
              ? "lend"
              : "borrow",
          openedAt:
            previous && previous.openedAt < executionTimestamp
              ? previous.openedAt
              : executionTimestamp,
        });
      }
    }
    return Promise.all(
      [...markets].reverse().map(async ([id, { side, openedAt }]) => {
        const current = await position(
          this.client,
          id,
          wallet,
          blockNumber,
          this.deployment.core,
        );
        return {
          id,
          side: current.debt ? "borrow" : current.credit ? "lend" : side,
          maturity: Number(current.market.maturity),
          openedAt: Number(openedAt),
          debt: current.debt,
          credit: current.credit,
          collateral:
            current.collateral.find(
              ({ token }) => token === this.deployment.wrapped,
            )?.assets ?? 0n,
          redeemable: current.redeemable,
        };
      }),
    );
  }

  async fills(id: Hex | undefined, toBlock: bigint, includeMatches = false) {
    const events = [];
    for (let start = this.fromBlock; start <= toBlock; start += 2000n) {
      const end = min(start + 1999n, toBlock);
      const matches =
        includeMatches && id
          ? await this.client.getLogs({
              address: this.product,
              event: askEvent,
              args: { askDigest: id },
              fromBlock: start,
              toBlock: end,
              strict: true,
            })
          : [];
      const logs = await this.client.getLogs({
        address: this.product,
        event: fillEvent,
        args: id
          ? { digest: [id, ...matches.map((m) => m.args.bidDigest)] }
          : undefined,
        fromBlock: start,
        toBlock: end,
        strict: true,
      });
      events.push(
        ...logs
          .filter(
            (log) =>
              log.args.tradingMarketId === this.deployment.tradingMarketId &&
              log.args.policyHash === this.deployment.policyHash,
          )
          .filter(
            (log) =>
              !id ||
              log.args.digest === id ||
              matches.some(
                (m) =>
                  m.transactionHash === log.transactionHash &&
                  m.args.bidDigest === log.args.digest &&
                  m.logIndex === log.logIndex + 1,
              ),
          )
          .map(({ args, transactionHash, blockNumber, logIndex }) => ({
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
