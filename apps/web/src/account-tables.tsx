import { Badge } from "@/components/ui/badge";
import { useQuery } from "@tanstack/react-query";
import { formatUnits } from "viem";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { MotionButton as Button } from "@/components/ui/motion-button";
import { InlineNotice } from "@/components/inline-notice";
import { Token } from "./token";
import { borrowHealthFactor, getHealthFactorColor } from "./borrow-health";
import {
  type Book,
  type Deployment,
  type QuoteRow,
  display,
  maturityDate,
  aprLabel,
} from "./market";
import type { Holding, PositionAction } from "./account-view";
import {
  portfolioPositions,
  type portfolioQuotes,
  usdAmount,
  usdLabel,
  type UsdPrice,
} from "./portfolio";
import {
  positionAssets,
  readPositionPrices,
  PRICE_CACHE_MS,
} from "./portfolio-prices";
import { PortfolioTableSkeleton } from "./portfolio-loading";

export type PositionTableAction = (
  profile: Deployment,
  holding: Holding,
  operation: PositionAction,
) => void;
export type QuoteTableAction = (
  profile: Deployment,
  quote: QuoteRow,
  operation: "cancel" | "withdraw-blue",
) => void;

export function PositionsTable({
  rows,
  groups,
  prices,
  busy,
  onAction,
  label = "Positions",
  emptyMessage = "No positions yet. Fill a quote to open a position.",
}: {
  rows: ReturnType<typeof portfolioPositions>;
  groups: { profile: Deployment; book: Book | null }[];
  prices: Map<string, UsdPrice>;
  busy: string;
  onAction: PositionTableAction;
  label?: string;
  emptyMessage?: string;
}) {
  return (
    <Table
      className="portfolio-table portfolio-positions-table"
      aria-label={label}
    >
      <TableCaption className="sr-only">
        Amount is outstanding debt for borrowers and credit for lenders. Health
        factor applies only to borrowers.
      </TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead scope="col">Position</TableHead>
          <TableHead scope="col">Amount</TableHead>
          <TableHead scope="col">Maturity</TableHead>
          <TableHead scope="col">Collateral</TableHead>
          <TableHead scope="col">Health factor</TableHead>
          <TableHead scope="col" className="text-right">
            Actions
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(({ key, profile, position }) => {
          const borrowing = position.side === "borrow";
          const amount = borrowing ? position.debt : position.credit;
          const health = borrowing
            ? borrowHealthFactor(
                position.debt,
                position.collateral,
                groups.find((g) => g.profile.id === profile.id)?.book ?? null,
              )
            : null;
          const loanUsd = usdAmount(
            amount,
            profile.loanDecimals,
            prices.get(profile.loanToken.toLowerCase()),
          );
          const collateralUsd = usdAmount(
            position.collateral,
            profile.collateralDecimals,
            prices.get(profile.wrappedCollateral.toLowerCase()),
          );
          return (
            <TableRow key={key}>
              <TableCell>
                <div className="portfolio-table-asset">
                  <Token
                    symbol={profile.loanSymbol}
                    chainId={profile.canonicalChainId}
                    address={profile.loanToken}
                    size="sm"
                  />
                  <div>
                    <strong>{borrowing ? "Borrow" : "Lend"}</strong>
                    <p>
                      {profile.loanSymbol} / {profile.collateralSymbol}
                    </p>
                  </div>
                </div>
              </TableCell>
              <TableCell>
                <strong>
                  {display(amount, profile.loanDecimals, true)}{" "}
                  {profile.loanSymbol}
                </strong>
                <p>{usdLabel(loanUsd)}</p>
              </TableCell>
              <TableCell>{maturityDate(position.maturity)}</TableCell>
              <TableCell>
                {borrowing ? (
                  <>
                    <strong>
                      {formatUnits(
                        position.collateral,
                        profile.collateralDecimals,
                      )}{" "}
                      {profile.collateralSymbol}
                    </strong>
                    <p>{usdLabel(collateralUsd)}</p>
                  </>
                ) : (
                  <span className="text-muted-foreground">0.00</span>
                )}
              </TableCell>
              <TableCell>
                <strong className={getHealthFactorColor(health)}>
                  {health === null ? "0.00" : health.toFixed(2)}
                </strong>
              </TableCell>
              <TableCell className="text-right">
                {borrowing ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!!busy}
                    onClick={() =>
                      onAction(profile, position, "add-collateral")
                    }
                  >
                    Manage
                  </Button>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!!busy || !position.redeemable}
                    onClick={() => onAction(profile, position, "redeem")}
                  >
                    Redeem
                  </Button>
                )}
              </TableCell>
            </TableRow>
          );
        })}
        {!rows.length && (
          <TableRow>
            <TableCell colSpan={6} className="portfolio-table-empty">
              {emptyMessage}
            </TableCell>
          </TableRow>
        )}
      </TableBody>
    </Table>
  );
}

export function QuotesTable({
  rows,
  busy,
  onAction,
  label = "Quotes",
  emptyMessage = "No quotes yet. Create a limit quote from a market.",
}: {
  rows: ReturnType<typeof portfolioQuotes>;
  busy: string;
  onAction: QuoteTableAction;
  label?: string;
  emptyMessage?: string;
}) {
  return (
    <Table
      className="portfolio-table portfolio-quotes-table"
      aria-label={label}
    >
      <TableCaption className="sr-only">
        Pending quotes open loans at fill. Their terms are rolling tenors, not
        fixed maturity dates. Amount is the signed cap followed by its remaining
        budget.
      </TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead scope="col">Quote</TableHead>
          <TableHead scope="col">Amount / remaining</TableHead>
          <TableHead scope="col">Fixed APR</TableHead>
          <TableHead scope="col">Term / expiry</TableHead>
          <TableHead scope="col">Collateral cap</TableHead>
          <TableHead scope="col">Status</TableHead>
          <TableHead scope="col" className="text-right">
            Actions
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(({ key, profile, quote }) => {
          const closed =
            ["cancelled", "expired"].includes(quote.status) ||
            (quote.status === "exhausted" && !quote.revolving);
          const rate = aprLabel(quote);
          return (
            <TableRow key={key}>
              <TableCell>
                <div className="portfolio-table-asset">
                  <Token
                    symbol={profile.loanSymbol}
                    chainId={profile.canonicalChainId}
                    address={profile.loanToken}
                    size="sm"
                  />
                  <div>
                    <strong>{quote.buy ? "Lend" : "Borrow"}</strong>
                    <p>
                      {profile.loanSymbol} / {profile.collateralSymbol}
                    </p>
                  </div>
                </div>
              </TableCell>
              <TableCell>
                <strong>
                  {quote.maxAssets
                    ? display(
                        BigInt(quote.maxAssets),
                        profile.loanDecimals,
                        true,
                      )
                    : "0.00"}{" "}
                  /{" "}
                  {display(BigInt(quote.remaining), profile.loanDecimals, true)}{" "}
                  {profile.loanSymbol}
                </strong>
              </TableCell>
              <TableCell>{`${rate}%`}</TableCell>
              <TableCell>
                <strong>{quote.tenor / 86400} days after fill</strong>
                <p>Expires {maturityDate(Number(quote.expiry))}</p>
              </TableCell>
              <TableCell>
                {quote.buy || !quote.maxWeth ? (
                  <span className="text-muted-foreground">0.00</span>
                ) : (
                  `${formatUnits(BigInt(quote.maxWeth), profile.collateralDecimals)} ${profile.collateralSymbol}`
                )}
              </TableCell>
              <TableCell className="portfolio-quote-status">
                <Badge
                  variant="secondary"
                  className="quote-status-badge"
                  data-tone={
                    quote.status === "active"
                      ? "positive"
                      : quote.status === "currently unfillable"
                        ? "caution"
                        : "neutral"
                  }
                >
                  {quote.status === "currently unfillable"
                    ? "Temporarily unavailable"
                    : quote.status.charAt(0).toUpperCase() +
                      quote.status.slice(1)}
                </Badge>
                {!closed && quote.fundingStatus && <p>{quote.fundingStatus}</p>}
              </TableCell>
              <TableCell className="text-right">
                {!closed ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={
                      !!busy || ![31337, 31338].includes(profile.chainId)
                    }
                    onClick={() => onAction(profile, quote, "cancel")}
                  >
                    Cancel quote
                  </Button>
                ) : quote.fundingSource === "blue" ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={
                      !!busy || ![31337, 31338].includes(profile.chainId)
                    }
                    onClick={() => onAction(profile, quote, "withdraw-blue")}
                  >
                    Withdraw Blue
                  </Button>
                ) : null}
              </TableCell>
            </TableRow>
          );
        })}
        {!rows.length && (
          <TableRow>
            <TableCell colSpan={7} className="portfolio-table-empty">
              {emptyMessage}
            </TableCell>
          </TableRow>
        )}
      </TableBody>
    </Table>
  );
}

/** Market-scoped positions: all canonical maturities for the selected product. */
export function MarketPositionsTable({
  deployment,
  positions,
  book,
  connected,
  busy,
  loading,
  error,
  onConnect,
  onAction,
}: {
  deployment: Deployment;
  positions: Holding[];
  book: Book | null;
  connected: boolean;
  busy: string;
  loading: boolean;
  error?: string;
  onConnect: () => void;
  onAction: PositionTableAction;
}) {
  const groups = [{ profile: deployment, positions, book }];
  const rows = portfolioPositions(groups);
  const assets = positionAssets(rows);
  const pricing = useQuery({
    queryKey: ["position-usd-prices", assets.map((a) => a.selector).join(",")],
    enabled: connected && assets.length > 0,
    queryFn: ({ signal }) => readPositionPrices(assets, signal),
    staleTime: PRICE_CACHE_MS,
    refetchInterval: PRICE_CACHE_MS,
    retry: false,
  });
  const prices =
    !pricing.isError && Date.now() - pricing.dataUpdatedAt <= PRICE_CACHE_MS
      ? (pricing.data ?? new Map())
      : new Map();
  if (!connected)
    return (
      <div className="account-quotes-empty">
        <Button variant="outline" onClick={onConnect}>
          Connect wallet
        </Button>
      </div>
    );
  if (loading && !rows.length)
    return <PortfolioTableSkeleton view="positions" framed={false} />;
  if (error && !rows.length)
    return <InlineNotice tone="error">{error}</InlineNotice>;
  return (
    <>
      {error && <InlineNotice tone="error">{error}</InlineNotice>}
      <PositionsTable
        {...{ rows, groups, prices, busy, onAction }}
        label="Positions in this market across maturities"
      />
    </>
  );
}
