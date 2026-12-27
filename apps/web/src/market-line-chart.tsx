import { skipToken, useQuery } from "@tanstack/react-query";
import { useId, useMemo, useState } from "react";
import {
  LineChart,
  LineChartLegend,
  LineChartPlot,
  type LineChartSeries,
  LineChartTooltip,
} from "@/components/charts/line-chart";
import { niceDomain } from "@/components/charts/xy/scale";
import { MotionActionTabs } from "@/components/motion-action-tabs";
import { DAY, type Deployment, maturityDate } from "./market";
import {
  type MarketRateHistory,
  type RateMarket,
  readMarketRate,
  readProductRate,
} from "./market-rate";
import { marketRateSamples } from "./market-rate-series";

const intervals = {
  "1m": 60,
  "5m": 5 * 60,
  "15m": 15 * 60,
  "1h": 60 * 60,
  "4h": 4 * 60 * 60,
  "1d": DAY,
} as const;
type ChartInterval = keyof typeof intervals;
const intervalOptions = (Object.keys(intervals) as ChartInterval[]).map(
  (value) => ({ value, label: value }),
);
const dateLabel = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const shortDate = new Intl.DateTimeFormat("en-US", {
  month: "numeric",
  day: "numeric",
  timeZone: "UTC",
});
const timeLabel = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});
const sideInfo = [
  { id: "lend", name: "Lend APR", color: "var(--liquidity-lend)" },
  { id: "borrow", name: "Borrow APR", color: "var(--liquidity-borrow)" },
] as const;
const formatApr = (value: number) => `${value.toFixed(2)}%`;
const fillTimeLabel = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  timeZone: "UTC",
});

function chartData(interval: number, history: MarketRateHistory | undefined) {
  const samples =
    history?.samples ?? marketRateSamples(history, interval, true);
  const timestamps = samples.map((sample) => sample.timestamp);
  const series: LineChartSeries[] = sideInfo.map((side) => ({
    ...side,
    values: samples.map((sample) => sample[side.id]),
  }));
  const { min, max } = niceDomain(
    samples.flatMap(({ lend, borrow }) =>
      [lend, borrow].filter((value) => value !== null),
    ),
    { includeZero: true },
  );
  return {
    categories: timestamps.map((timestamp) => {
      const date = new Date(timestamp * 1000);
      if (interval === DAY) return dateLabel.format(date);
      const time = timeLabel.format(date);
      return interval < intervals["1h"]
        ? time
        : `${shortDate.format(date)} ${time}`;
    }),
    series,
    samples,
    domain: [min, max] as const,
  };
}

export function MarketLineChart(
  props:
    | { market?: RateMarket; chainId: number }
    | {
        deployment: Deployment;
        tenor: number;
      },
) {
  const [selectedInterval, setInterval] = useState<ChartInterval>(
    "deployment" in props ? "5m" : "1d",
  );
  const panelId = useId();
  const interval = intervals[selectedInterval];
  const lookback = interval === DAY ? 30 * DAY : 60 * interval;
  const market = "market" in props ? props.market : undefined;
  const history = useQuery({
    queryKey:
      "deployment" in props
        ? [
            "product-apr-history",
            props.deployment.chainId,
            props.deployment.product,
            props.deployment.id,
            props.tenor,
            selectedInterval,
          ]
        : [
            "midnight-apr-history",
            props.chainId,
            props.market?.market_id,
            selectedInterval,
          ],
    queryFn:
      "deployment" in props
        ? ({ signal }) =>
            readProductRate(
              props.deployment,
              props.tenor,
              { interval, window: lookback },
              signal,
            )
        : market
          ? ({ signal }) =>
              readMarketRate(
                market,
                Math.floor(Date.now() / 1000),
                { interval, window: lookback, lastExecuted: true },
                signal,
              )
          : skipToken,
    staleTime: Math.min(interval, 300) * 1000,
    refetchInterval: 15_000,
  });

  const { categories, series, domain, samples } = useMemo(
    () => chartData(interval, history.data),
    [interval, history.data],
  );
  const unavailable = history.isError;
  const noData = unavailable
    ? "Fill history unavailable."
    : "No fills in this interval.";
  const label = history.isPending
    ? "Fixed APR"
    : market
      ? `${selectedInterval} fixed APR for the ${maturityDate(market.maturity)} market`
      : `${selectedInterval} executed fixed APR for ${"tenor" in props ? props.tenor / DAY : ""} day TermProduct fills`;

  return (
    <LineChart
      className="trading-chart space-y-0"
      categories={categories}
      series={series}
      domain={domain}
      variant="line"
      curve="step-after"
      formatTick={formatApr}
      formatValue={formatApr}
      status={history.isPending ? "loading" : "ready"}
      loadingLabel=""
      labels={{ noData: "No fill", missing: "no fill" }}
      label={label}
    >
      <header className="trading-chart-header">
        <LineChartLegend className="trading-chart-legend" />
        <MotionActionTabs
          className="trading-chart-intervals"
          label="Chart interval"
          panelId={panelId}
          value={selectedInterval}
          options={intervalOptions}
          onChange={setInterval}
        />
      </header>
      <div
        className="trading-chart-body"
        id={panelId}
        role="tabpanel"
        aria-labelledby={`${panelId}-tab-${selectedInterval}`}
      >
        {history.isPending ? (
          <div className="market-chart-placeholder" aria-hidden="true">
            {[1, 2, 3, 4, 5].map((row) => (
              <span key={row} className="market-placeholder" />
            ))}
          </div>
        ) : (
          <LineChartPlot
            className="trading-chart-plot"
            height="fill"
            fadeEdges={false}
            maxCategoryLabels={5}
            showActiveLabel={false}
            rightPadding={
              selectedInterval === "1h" || selectedInterval === "4h" ? 40 : 22
            }
            fillMissing={false}
            emptyLabel={noData}
          />
        )}
      </div>
      <LineChartTooltip>
        {({ category, index, rows }) => (
          <div className="w-60 space-y-2">
            <p className="text-label font-medium">{category}</p>
            {rows.map((row) => {
              const side = row.id as "lend" | "borrow";
              const lastFill = samples[index]?.lastFillAt[side];
              return (
                <div key={row.id} className="space-y-0.5">
                  <div className="flex items-center gap-2 text-label">
                    <span
                      className="h-2.5 w-1 rounded-full"
                      style={{ backgroundColor: row.color }}
                    />
                    <span className="flex-1 text-muted-foreground">
                      {row.name}
                    </span>
                    <span className="font-mono tabular-nums">
                      {formatApr(row.value ?? 0)}
                    </span>
                  </div>
                  <p className="pl-3 text-caption text-muted-foreground">
                    {lastFill === null || lastFill === undefined
                      ? "No fills yet in this window"
                      : `${fillTimeLabel.format(new Date(lastFill * 1000))} UTC`}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </LineChartTooltip>
    </LineChart>
  );
}
