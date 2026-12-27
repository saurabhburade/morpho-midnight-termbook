import { useLivePositions, liveHoldings } from "./live-positions";
import { formatHealth, liveChain } from "./market";
import { walletQuotes } from "./wallet-quotes";
import { getHealthFactorColor } from "./borrow-health";
import {
  PositionsTable,
  QuotesTable,
  type BlueWithdrawalAction,
} from "./account-tables";
import {
  blueWithdrawalQuery,
  prefetchBlueWithdrawals,
} from "./blue-withdrawal";
import { blueDepositRows, readPortfolioBlueSupply } from "./portfolio-blue";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { toast } from "@/components/ui/toast";
import { base, mainnet } from "viem/chains";
import { Skeleton } from "@/components/ui/skeleton";
import { PortfolioTableSkeleton } from "./portfolio-loading";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AssetFilter } from "./asset-filter";
import {
  portfolioAssetOptions,
  cumulativeHealth,
  isClosedQuote,
  openQuoteCounts,
} from "./portfolio";
import {
  positionAssets,
  readPositionPrices,
  PRICE_CACHE_MS,
} from "./portfolio-prices";
import { portfolioUsd, usdLabel } from "./portfolio";
import { useEffect, useId, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { Check, Copy, Info, RefreshCw, ScanSearch } from "lucide-react";
import {
  skipToken,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { usePublicClient } from "wagmi";
import type { Address } from "viem";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/motion/tabs";
import { MotionButton as Button } from "@/components/ui/motion-button";
import { InlineNotice } from "@/components/inline-notice";

import {
  type Book,
  type Deployment,
  type QuoteAction,
  type QuoteRow,
  request,
} from "./market";
import type { Holding, PositionAction } from "./account-view";
import {
  portfolioPositions,
  type PositionSort,
  portfolioQuotes,
  matchesAssets,
  type QuoteSort,
} from "./portfolio";

export function PortfolioView({
  deployment,
  account,
  registryLoading = false,
  withdrawalProfiles,
  refreshKey,
  busy,
  onRefresh,
  onConnect,
  onQuoteAction,
  onPositionAction,
  onBlueWithdraw,
}: {
  deployment: Pick<Deployment, "chainId">;
  account: Address | null;
  registryLoading?: boolean;
  withdrawalProfiles?: Deployment[];
  refreshKey: number;
  busy: string;
  onRefresh: () => void;
  onConnect: () => void;
  onQuoteAction: (
    profile: Deployment,
    row: QuoteRow,
    operation: QuoteAction,
  ) => void;
  onPositionAction: (
    profile: Deployment,
    holding: Holding,
    operation: PositionAction,
  ) => void;
  onBlueWithdraw?: BlueWithdrawalAction;
}) {
  const live = liveChain(deployment.chainId);
  const native = useLivePositions(
    deployment.chainId,
    registryLoading ? null : account,
    refreshKey,
  );
  const client = usePublicClient({ chainId: deployment.chainId });
  const queryClient = useQueryClient();
  const canWithdraw = !!onBlueWithdraw && !busy;
  const blue = useQuery({
    queryKey: [
      "portfolio-blue-supply",
      deployment.chainId,
      account,
      refreshKey,
    ],
    queryFn:
      account && !registryLoading
        ? ({ signal, queryKey }) =>
            readPortfolioBlueSupply(
              deployment.chainId,
              account,
              client,
              signal,
              canWithdraw &&
                withdrawalProfiles &&
                !queryClient.getQueryData(queryKey)
                ? (sources) =>
                    prefetchBlueWithdrawals(
                      queryClient,
                      account,
                      sources,
                      withdrawalProfiles,
                    )
                : undefined,
            )
        : skipToken,
    placeholderData: (previous, query) =>
      query?.queryKey[1] === deployment.chainId && query.queryKey[2] === account
        ? previous
        : undefined,
    refetchInterval: 30_000,
    retry: false,
  });
  const bluePositions = blue.data?.positions ?? [];
  const blueLoading = !!account && blue.isPending && blue.isFetching;
  const blueUnavailable = blue.isError || blue.data?.unavailable;
  const [tab, setTab] = useState("positions");
  const [loanFilter, setLoanFilter] = useState<string[]>([]);
  const [collateralFilter, setCollateralFilter] = useState<string[]>([]);
  const [quoteSort, setQuoteSort] = useState<QuoteSort>("created");
  const [positionSort, setPositionSort] = useState<PositionSort>(
    live ? "opened" : "maturity",
  );
  const portfolio = useQuery({
    queryKey: ["portfolio", deployment.chainId, account, refreshKey],
    enabled: !!account && !registryLoading,
    queryFn: async ({ signal }) => {
      const wallet = account;
      if (!wallet) return [];
      const profiles = await request<Deployment[]>("/deployments", { signal });
      return Promise.all(
        profiles
          .filter((p) => p.chainId === deployment.chainId)
          .map(async (profile) => {
            type WireHolding = Omit<
              Holding,
              "debt" | "credit" | "collateral" | "redeemable" | "principal"
            > &
              Record<
                "debt" | "credit" | "collateral" | "redeemable",
                string
              > & {
                principal?: string | null;
              };
            const [rows, books] = await Promise.all([
              live
                ? Promise.resolve([] as WireHolding[])
                : request<WireHolding[]>(
                    `/positions?deployment=${encodeURIComponent(profile.id)}&wallet=${account}`,
                    { signal },
                  ),
              Promise.all(
                profile.tenors.map((tenor) =>
                  request<Book>(
                    `/book?tenor=${tenor}&deployment=${encodeURIComponent(profile.id)}`,
                    { signal },
                  ),
                ),
              ),
            ]);
            return {
              profile,
              positions: rows.map((p) => ({
                ...p,
                debt: BigInt(p.debt),
                credit: BigInt(p.credit),
                principal: p.principal == null ? null : BigInt(p.principal),
                collateral: BigInt(p.collateral),
                redeemable: BigInt(p.redeemable),
              })),
              book: books[0] ?? null,
              quotes: walletQuotes(books, wallet),
            };
          }),
      );
    },
    placeholderData: (previous, query) =>
      query?.queryKey[1] === deployment.chainId && query.queryKey[2] === account
        ? previous
        : undefined,
    refetchInterval: 30_000,
    retry: false,
  });
  // Once the books arrive, keep only withdrawable deposits warm.
  const withdrawals = [];
  if (account && canWithdraw && portfolio.data) {
    for (const position of bluePositions) {
      for (const { deposit, withdrawalProfile } of blueDepositRows(
        position,
        portfolio.data,
      )) {
        if (!withdrawalProfile) continue;
        withdrawals.push({
          deposit,
          query: blueWithdrawalQuery(
            withdrawalProfile,
            account,
            position.marketId,
            deposit,
          ),
        });
      }
    }
  }
  const checks = useQueries({ queries: withdrawals.map(({ query }) => query) });
  const checkingWithdrawals = new Set(
    withdrawals
      .filter((_, i) => checks[i].isLoading)
      .map(({ deposit }) => deposit),
  );

  const groups = (portfolio.data ?? []).map((g) =>
    live ? { ...g, positions: liveHoldings(g.profile, native.data) } : g,
  );
  const positionsLoading =
    !!account &&
    (portfolio.isFetching || blue.isFetching || (live && native.isFetching));
  const refreshDisabled =
    registryLoading || !account || !!busy || positionsLoading;
  const initialLoading =
    !!account && (portfolio.isPending || (live && native.isPending));
  const filters = { loan: loanFilter, collateral: collateralFilter };
  const positionRows = portfolioPositions(groups, positionSort).filter((row) =>
    matchesAssets(row.profile, filters),
  );
  const blueRows = bluePositions.filter(({ profile }) =>
    matchesAssets(profile, filters),
  );
  const quoteRows = portfolioQuotes(groups, filters, quoteSort);
  const allPositionRows = portfolioPositions(groups);
  const assets = positionAssets(
    allPositionRows,
    bluePositions.map(({ profile }) => profile),
  );
  const pricing = useQuery({
    queryKey: ["position-usd-prices", assets.map((a) => a.selector).join(",")],
    enabled: assets.length > 0,
    queryFn: ({ signal }) => readPositionPrices(assets, signal),
    staleTime: PRICE_CACHE_MS,
    refetchInterval: PRICE_CACHE_MS,
    retry: false,
  });
  const prices =
    !pricing.isError && Date.now() - pricing.dataUpdatedAt <= PRICE_CACHE_MS
      ? (pricing.data ?? new Map())
      : new Map();
  const dollars = portfolioUsd(allPositionRows, prices, bluePositions);
  const valuationLoading =
    initialLoading ||
    (!!account && assets.length > 0 && pricing.isPending && pricing.isFetching);
  const health = cumulativeHealth(groups, prices);
  const counts = openQuoteCounts(groups);
  const ready =
    !!account &&
    (!live || !native.isError) &&
    !portfolio.isPending &&
    !portfolio.isError;
  const totalLabel = (value: number | null) =>
    ready && value !== null ? usdLabel(value) : "0.00";
  const healthExplanation =
    "Informational aggregate: total oracle-derived borrowing capacity in USD divided by total debt in USD. Each market liquidates independently; collateral cannot offset debt in another market.";
  const [healthTipOpen, setHealthTipOpen] = useState(false);
  const healthTipId = useId();
  const [copiedAddress, setCopiedAddress] = useState<{
    account: Address;
  } | null>(null);
  const copiedAccount = copiedAddress?.account;
  const reducedMotion = useReducedMotion();
  useEffect(() => {
    if (!copiedAddress) return;
    const timer = window.setTimeout(() => setCopiedAddress(null), 5_000);
    return () => window.clearTimeout(timer);
  }, [copiedAddress]);
  const explorer =
    deployment.chainId === mainnet.id
      ? mainnet.blockExplorers.default.url
      : deployment.chainId === base.id
        ? base.blockExplorers.default.url
        : undefined;
  const explorerReason = !account
    ? "Connect a wallet to view its address."
    : !explorer
      ? "No block explorer is available for this local test network."
      : "View address on explorer";
  async function copyAddress() {
    if (!account) return;
    try {
      await navigator.clipboard.writeText(account);
      setCopiedAddress({ account });
      toast.add({ title: "Address copied", type: "success" });
    } catch {
      toast.add({
        title: "Could not copy address",
        description:
          "Clipboard access is unavailable. Select and copy the address manually.",
        type: "error",
      });
    }
  }
  return (
    <TooltipProvider delay={200}>
      <section className="portfolio-page">
        <div className="portfolio-heading">
          <div className="portfolio-account-address">
            {account ? (
              <h1 className="portfolio-address truncate" title={account}>
                {`${account.slice(0, 6)}...${account.slice(-4)}`}
              </h1>
            ) : (
              <h1>Connect your wallet</h1>
            )}
          </div>
          <div className="portfolio-header-actions">
            {account ? (
              <>
                <Tooltip>
                  <TooltipTrigger
                    render={<Button variant="outline" size="icon" />}
                    aria-label={
                      copiedAccount === account
                        ? "Address copied"
                        : "Copy address"
                    }
                    onClick={() => void copyAddress()}
                  >
                    <span
                      className="relative grid size-[17px] place-items-center"
                      aria-hidden="true"
                    >
                      {[
                        { Icon: Copy, state: "copy" },
                        { Icon: Check, state: "copied" },
                      ].map(({ Icon, state }) => {
                        const visible =
                          (copiedAccount === account) === (state === "copied");
                        return (
                          <motion.span
                            key={state}
                            className="absolute inset-0 grid place-items-center"
                            initial={false}
                            animate={{
                              opacity: visible ? 1 : 0,
                              scale: visible ? 1 : 0.25,
                              filter: visible ? "blur(0px)" : "blur(4px)",
                            }}
                            transition={
                              reducedMotion
                                ? { duration: 0 }
                                : { type: "spring", duration: 0.3, bounce: 0 }
                            }
                          >
                            <Icon className="size-[17px]" />
                          </motion.span>
                        );
                      })}
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>
                    {copiedAccount === account
                      ? "Address copied"
                      : "Copy address"}
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  {explorer ? (
                    <TooltipTrigger
                      render={<Button variant="outline" size="icon" />}
                      aria-label="View address on explorer"
                      onClick={() =>
                        window.open(
                          `${explorer}/address/${account}`,
                          "_blank",
                          "noopener,noreferrer",
                        )
                      }
                    >
                      <ScanSearch aria-hidden="true" />
                    </TooltipTrigger>
                  ) : (
                    <TooltipTrigger
                      render={<Button variant="outline" size="icon" />}
                      aria-disabled="true"
                      closeOnClick={false}
                      aria-label={explorerReason}
                    >
                      <ScanSearch aria-hidden="true" />
                    </TooltipTrigger>
                  )}
                  <TooltipContent>{explorerReason}</TooltipContent>
                </Tooltip>
              </>
            ) : (
              <Button variant="outline" size="sm" onClick={onConnect}>
                Connect wallet
              </Button>
            )}
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={refreshDisabled}
                    focusableWhenDisabled
                  />
                }
                onClick={onRefresh}
              >
                <RefreshCw
                  aria-hidden="true"
                  data-icon="inline-start"
                  className={positionsLoading ? "spin" : undefined}
                />
                Refresh
              </TooltipTrigger>
              <TooltipContent>Refresh portfolio</TooltipContent>
            </Tooltip>
          </div>
        </div>
        <div className="portfolio-details">
          <Tabs variant="underline" value={tab} onValueChange={setTab}>
            <div className="portfolio-table-heading">
              <TabsList
                aria-label="Portfolio views"
                wrapperClassName="portfolio-tabs-list"
                className="terminal-account-tabs"
              >
                {[
                  ["positions", "Positions"],
                  ["quotes", "Quotes"],
                  ["activity", "Activity"],
                ].map(([value, label]) => (
                  <TabsTrigger
                    key={value}
                    value={value}
                    indicatorClassName="account-tab-indicator"
                  >
                    {label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>
            {(registryLoading || initialLoading) && (
              <span className="sr-only" role="status">
                Loading portfolio…
              </span>
            )}
            <dl
              className="portfolio-summary"
              aria-busy={registryLoading || initialLoading || valuationLoading}
            >
              <div>
                <dt>Total lent</dt>
                <dd>
                  {registryLoading || valuationLoading || blueLoading ? (
                    <Skeleton className="h-7 w-28" aria-hidden="true" />
                  ) : ready && (blueUnavailable || dollars.lent === null) ? (
                    "Unavailable"
                  ) : (
                    totalLabel(dollars.lent)
                  )}
                </dd>
              </div>
              <div>
                <dt>Total borrowed</dt>
                <dd>
                  {registryLoading || valuationLoading ? (
                    <Skeleton className="h-7 w-28" aria-hidden="true" />
                  ) : (
                    totalLabel(dollars.debt)
                  )}
                </dd>
              </div>
              <div>
                <dt>Total collateral</dt>
                <dd>
                  {registryLoading || valuationLoading ? (
                    <Skeleton className="h-7 w-28" aria-hidden="true" />
                  ) : (
                    totalLabel(dollars.collateral)
                  )}
                </dd>
              </div>
              <div>
                <dt>
                  <span className="inline-flex items-center gap-1">
                    Cumulative health factor
                    <Tooltip
                      open={healthTipOpen}
                      triggerId={healthTipId}
                      onOpenChange={setHealthTipOpen}
                    >
                      <TooltipTrigger
                        id={healthTipId}
                        closeOnClick={false}
                        onClick={() => setHealthTipOpen(true)}
                        render={<Button variant="ghost" size="icon-xs" />}
                        aria-label="About cumulative health factor"
                      >
                        <Info aria-hidden="true" />
                      </TooltipTrigger>
                      <TooltipContent className="max-w-72">
                        {healthExplanation}
                      </TooltipContent>
                    </Tooltip>
                  </span>
                </dt>
                <dd className={getHealthFactorColor(ready ? health : null)}>
                  {registryLoading || valuationLoading ? (
                    <Skeleton className="h-7 w-16" aria-hidden="true" />
                  ) : ready && health !== null ? (
                    formatHealth(health)
                  ) : (
                    "0.00"
                  )}
                </dd>
              </div>
              <div>
                <dt>Open quotes</dt>
                <dd>
                  {registryLoading || initialLoading ? (
                    <Skeleton className="h-7 w-12" aria-hidden="true" />
                  ) : ready ? (
                    counts.total
                  ) : (
                    "0"
                  )}
                </dd>
                <dd className="portfolio-summary-detail">
                  {registryLoading || initialLoading ? (
                    <Skeleton className="h-3 w-28" aria-hidden="true" />
                  ) : ready ? (
                    `${counts.lend} Lending · ${counts.borrow} Borrowing`
                  ) : (
                    "0 Lending · 0 Borrowing"
                  )}
                </dd>
              </div>
            </dl>
            <div className="portfolio-asset-filters">
              <AssetFilter
                label="Loan asset"
                options={portfolioAssetOptions(groups, "loan", bluePositions)}
                selected={loanFilter}
                onChange={setLoanFilter}
              />
              <AssetFilter
                label="Collateral asset"
                options={portfolioAssetOptions(
                  groups,
                  "collateral",
                  bluePositions,
                )}
                selected={collateralFilter}
                onChange={setCollateralFilter}
              />
              <div className="portfolio-sort">
                {tab === "positions" ? (
                  <Select
                    items={[
                      {
                        value: "maturity",
                        label: "Maturity · soonest first",
                      },
                      { value: "opened", label: "Opened · newest first" },
                    ]}
                    value={positionSort}
                    onValueChange={(next) => {
                      if (next === "maturity" || next === "opened")
                        setPositionSort(next);
                    }}
                  >
                    <SelectTrigger aria-label="Sort positions">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent align="end" alignItemWithTrigger={false}>
                      <SelectGroup>
                        <SelectItem value="maturity">
                          Maturity · soonest first
                        </SelectItem>
                        <SelectItem value="opened">
                          Opened · newest first
                        </SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                ) : (
                  <Select
                    items={[
                      { value: "created", label: "Created · newest first" },
                      { value: "expiry", label: "Expiry · soonest first" },
                      { value: "tenor", label: "Tenor · shortest first" },
                    ]}
                    value={quoteSort}
                    onValueChange={(next) => {
                      if (
                        next === "created" ||
                        next === "expiry" ||
                        next === "tenor"
                      )
                        setQuoteSort(next);
                    }}
                  >
                    <SelectTrigger aria-label="Sort quotes">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent align="end" alignItemWithTrigger={false}>
                      <SelectGroup>
                        <SelectItem value="created">
                          Created · newest first
                        </SelectItem>
                        <SelectItem value="expiry">
                          Expiry · soonest first
                        </SelectItem>
                        <SelectItem value="tenor">
                          Tenor · shortest first
                        </SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                )}
              </div>
            </div>
            {portfolio.isRefetchError && portfolio.data && (
              <InlineNotice tone="error">
                Could not refresh your portfolio. Showing the last loaded data;
                refresh to try again.
              </InlineNotice>
            )}
            <TabsContent value="positions">
              {account && blueUnavailable && (
                <InlineNotice tone="error">
                  Some Morpho Blue balances or rates are unavailable. Refresh to
                  retry.
                </InlineNotice>
              )}
              {account && live && native.isError && (
                <InlineNotice tone="error">
                  Wallet positions unavailable. Refresh to retry.
                </InlineNotice>
              )}
              {account && native.data?.scope === "product" && (
                <InlineNotice>
                  Morpho unavailable. Only product markets discovered by Envio
                  are shown.
                </InlineNotice>
              )}
              {portfolio.isError && !portfolio.data ? (
                <InlineNotice tone="error">
                  Could not load your portfolio. Refresh to try again.
                </InlineNotice>
              ) : initialLoading || blueLoading ? (
                <PortfolioTableSkeleton view="positions" showPositionRate />
              ) : !account ? (
                <div className="account-quotes-empty">
                  <Button onClick={onConnect}>Connect wallet</Button>
                </div>
              ) : bluePositions.length > 0 || !native.isError ? (
                <Card className="portfolio-table-card gap-0 py-0">
                  <CardHeader className="sr-only">
                    <CardTitle>Positions</CardTitle>
                    <CardDescription>
                      Your positions across assets and maturities.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="p-0">
                    <PositionsTable
                      rows={native.isError ? [] : positionRows}
                      bluePositions={blueRows}
                      checkingWithdrawals={checkingWithdrawals}
                      groups={groups}
                      prices={prices}
                      busy={busy}
                      onAction={onPositionAction}
                      onBlueWithdraw={onBlueWithdraw}
                      label="Portfolio positions"
                      emptyMessage={
                        allPositionRows.length || bluePositions.length
                          ? "No positions match these assets."
                          : live
                            ? "No supported positions on this network."
                            : undefined
                      }
                    />
                  </CardContent>
                </Card>
              ) : null}
            </TabsContent>
            {["quotes", "activity"].map((view) => {
              const activity = view === "activity";
              return (
                <TabsContent key={view} value={view}>
                  {account && portfolio.isError && !portfolio.data ? (
                    <InlineNotice tone="error">
                      Could not load your quotes. Refresh to try again.
                    </InlineNotice>
                  ) : initialLoading ? (
                    <PortfolioTableSkeleton view="quotes" />
                  ) : !account ? (
                    <div className="account-quotes-empty">
                      <Button onClick={onConnect}>Connect wallet</Button>
                    </div>
                  ) : (
                    <Card className="portfolio-table-card gap-0 py-0">
                      <CardHeader className="sr-only">
                        <CardTitle>
                          {activity ? "Activity" : "Quotes"}
                        </CardTitle>
                        <CardDescription>
                          Your signed quotes across assets and rolling tenors.
                        </CardDescription>
                      </CardHeader>
                      <CardContent className="p-0">
                        <QuotesTable
                          rows={quoteRows.filter(
                            ({ quote }) => isClosedQuote(quote) === activity,
                          )}
                          bluePositions={blue.isError ? [] : bluePositions}
                          busy={busy}
                          onAction={onQuoteAction}
                          label={
                            activity
                              ? "Portfolio quote activity"
                              : "Portfolio quotes"
                          }
                          emptyMessage={
                            groups.some((group) =>
                              group.quotes.some(
                                (q) => isClosedQuote(q) === activity,
                              ),
                            )
                              ? "No quotes match these assets."
                              : activity
                                ? "No closed quotes yet."
                                : "No open quotes yet."
                          }
                        />
                      </CardContent>
                    </Card>
                  )}
                </TabsContent>
              );
            })}
          </Tabs>
        </div>
      </section>
    </TooltipProvider>
  );
}
