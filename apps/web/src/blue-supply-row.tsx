import { DetailTooltip, HexTooltip } from "@/components/detail-tooltip";
import { MotionButton as Button } from "@/components/ui/motion-button";
import { Skeleton } from "@/components/ui/skeleton";
import { TableCell, TableRow } from "@/components/ui/table";
import { DAY, display } from "./market";
import { type UsdPrice, usdAmount, usdLabel } from "./portfolio";
import {
  type BlueFundingQuote,
  type BlueSupplyPosition,
  type BlueSupplyDeposit,
} from "./portfolio-blue";
import { Token } from "./token";

function ParticipatingMarkets({
  quotes,
  symbol,
}: {
  quotes: BlueFundingQuote[];
  symbol: string;
}) {
  const markets = Map.groupBy(quotes, (quote) =>
    quote.tradingMarketId.toLowerCase(),
  );
  if (!markets.size) return "No linked quotes";
  return (
    <DetailTooltip
      detail={
        <span className="grid gap-1">
          {Array.from(markets, ([id, rows]) => {
            const tenors = [...new Set(rows.map(({ tenor }) => tenor))].sort(
              (a, b) => a - b,
            );
            return (
              <span key={id}>
                {symbol} / {rows[0].collateralSymbol} ·{" "}
                {tenors.map((term) => `${term / DAY}d`).join(", ")}
              </span>
            );
          })}
        </span>
      }
    >
      {markets.size} {markets.size === 1 ? "market" : "markets"}
    </DetailTooltip>
  );
}

export function BlueSupplyRow({
  position: { profile, apr },
  deposit,
  quotes,
  price,
  busy,
  checkingWithdrawal,
  onWithdraw,
}: {
  position: BlueSupplyPosition;
  deposit: BlueSupplyDeposit;
  quotes: BlueFundingQuote[];
  price?: UsdPrice;
  busy: string;
  checkingWithdrawal?: boolean;
  onWithdraw?: () => void;
}) {
  const { assets } = deposit;
  return (
    <TableRow>
      <TableCell>
        <div className="portfolio-table-asset">
          <Token
            symbol={profile.loanSymbol}
            chainId={profile.canonicalChainId}
            address={profile.loanToken}
            size="sm"
          />
          <div>
            <strong>Morpho Blue supply</strong>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 text-caption text-muted-foreground">
              <span>
                {profile.loanSymbol} / {profile.collateralSymbol}
              </span>
              {quotes.length === 1 && <HexTooltip value={quotes[0].id} />}
            </div>
          </div>
        </div>
      </TableCell>
      <TableCell>
        <strong>
          {display(assets, profile.loanDecimals, true)} {profile.loanSymbol}
        </strong>
        <p>{usdLabel(usdAmount(assets, profile.loanDecimals, price))}</p>
      </TableCell>
      <TableCell>
        <strong>{apr.toFixed(2)}%</strong>
        <p>Variable APR</p>
      </TableCell>
      <TableCell>
        <ParticipatingMarkets quotes={quotes} symbol={profile.loanSymbol} />
      </TableCell>
      <TableCell className="text-muted-foreground">0.00</TableCell>
      <TableCell className="text-muted-foreground">0.00</TableCell>
      <TableCell className="text-right">
        {checkingWithdrawal ? (
          <Skeleton
            role="status"
            aria-label="Checking withdrawal availability"
            className="ml-auto h-8 w-22 max-w-full rounded-full bg-foreground/10"
          />
        ) : (
          onWithdraw && (
            <Button
              variant="outline"
              size="sm"
              disabled={!!busy}
              onClick={onWithdraw}
            >
              Withdraw
            </Button>
          )
        )}
      </TableCell>
    </TableRow>
  );
}
