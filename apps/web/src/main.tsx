import { baseProduct, canTrade } from "./base-trading";
import { markets } from "./config/markets";
import { useLivePositions, liveHoldings } from "./live-positions";

import { LendRateRow } from "./lend-rate-comparison";
import { ClickSoundProvider, ClickSoundToggle } from "@/components/click-sound";
import { HexTooltip, TokenAmount } from "@/components/detail-tooltip";
import { InlineNotice } from "@/components/inline-notice";
import { MorphoBadge } from "@/components/morpho-badge";
import { About } from "./about";
import { MarketPositionsTable } from "./account-tables";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { WagmiProvider, useAccount, useSwitchChain } from "wagmi";
import { ArrowUpRight, Orbit, X } from "lucide-react";
import { MotionConfig } from "motion/react";
import { usePathname, useSearchParams } from "next/navigation";
import {
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { formatUnits, type Address, type Hex } from "viem";
import { base } from "viem/chains";
import { clientFor, networks } from "../../../packages/sdk/src/chain.ts";
import { readBlueMarket } from "../../../packages/sdk/src/blue.ts";
import { fixedHex } from "../../../packages/sdk/src/quote.ts";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import { MotionButton as Button } from "@/components/ui/motion-button";
import { Skeleton } from "@/components/ui/skeleton";
import { Toaster, toast } from "@/components/ui/toast";
import { Tabs, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { RangeSlider } from "@/components/motion/range-slider";
import { TicketAmount } from "./order-ticket";
import { PositionPreview } from "./position-preview";
import {
  hasPositionAmount,
  positionActionAmount,
  positionAmountAtShare,
  positionAmountShare,
} from "./position-action";
import {
  type Activity,
  type Holding,
  type PositionAction,
  QuoteDialog,
} from "./account-view";
import {
  type HostedChain,
  liveChain,
  matchesProductMarket,
  type Book,
  type Deployment,
  type QuoteInput,
  type QuoteDraft,
  type QuoteAction,
  type QuoteRow,
  DAY,
  maturityDate,
  aprLabel,
  display,
  formatHealth,
  formatTokenUnits,
  networkName,
  request,
  short,
  uid,
} from "./market";
import { fillTermsChanged, validateFill } from "./fill-review";
import { readProductBook } from "./order-book";
import { quoteCancellationDetails } from "./quote-cancel-review";
import { type FillInput, MarketView } from "./market-view";
import { compatibleBook } from "./market-catalog";
import { navigateMarket, resolveMarket, useMarketRoute } from "./market-route";
import { TradingMarket } from "./trading-market";
import { PortfolioView } from "./portfolio-view";
import { blueWithdrawalQuery, cachedBlueWithdrawal } from "./blue-withdrawal";
import type { BlueSupplyDeposit } from "./portfolio-blue";
import {
  TransactionDialog,
  type TransactionSummaryItem,
  type TransactionHero,
} from "./transaction-dialog";
import {
  borrowHealthFactor,
  getHealthFactorColor,
  MIN_BORROW_HEALTH_FACTOR,
} from "./borrow-health";
import { NetworkSelector } from "./network-selector";
import {
  retainTransactionSteps,
  transactionError,
  type TransactionState,
} from "./transaction";
import {
  closePosition,
  matchQuotes,
  fillQuote,
  manageQuote,
  publishQuote,
  readPosition,
  readWalletFunds,
  withdrawBlueSupply,
  type Position,
} from "./wallet";
import { useLendSource } from "./lend-source";
import { canFundLend } from "./blue-funding";
import {
  anvilEnabled,
  combinedFork,
  forkWagmiConfig,
  isCombinedForkRoute,
  localChain,
  wagmiConfig,
  walletModal,
  type WalletSession,
} from "./wallet-config";
import { useOpenWallet, WalletButton, WalletDialogs } from "./wallet-modal";

type Screen = "markets" | "portfolio" | "about";
function useScreen(): Screen {
  const path = usePathname();
  if (path === "/about") return "about";
  return path === "/portfolio" ? "portfolio" : "markets";
}
function setScreen(screen: Screen) {
  const path = screen === "markets" ? "/" : `/${screen}`;
  if (location.pathname !== path) {
    history.pushState(null, "", path + location.search);
    window.scrollTo(0, 0);
  }
}
type Review =
  | { kind: "match"; match: import("./market").Match }
  | { kind: "fill"; input: FillInput }
  | {
      kind: "position";
      holding: Holding;
      operation: PositionAction;
      amount?: string;
      positionCheck?:
        | { status: "checking" }
        | { status: "failed"; detail: string };
    }
  | {
      kind: "blue-withdrawal";
      marketId: Hex;
      deposit: BlueSupplyDeposit;
      recipient: Address;
      preview?: { assets: bigint; shares: bigint };
      previewError?: string;
    }
  | { kind: "quote"; row: QuoteRow; operation: QuoteAction };

const reviewState = { phase: "review" } as const;
const quoteActions = {
  cancel: { title: "Cancel quote", success: "Quote cancelled" },
  "cancel-and-withdraw": {
    title: "Cancel and withdraw",
    success: "Quote cancelled and Morpho Blue funds withdrawn",
  },
  "withdraw-blue": {
    title: "Withdraw Blue funds",
    success: "Morpho Blue funds withdrawn",
  },
};
const positionActions = {
  repay: { title: "Repay debt", success: "Debt repaid" },
  "repay-partial": {
    title: "Partial repayment",
    success: "Debt partially repaid",
  },
  "add-collateral": { title: "Add collateral", success: "Collateral added" },
  "remove-collateral": {
    title: "Remove collateral",
    success: "Collateral removed",
  },
  redeem: { title: "Redeem credit", success: "Credit redeemed" },
  withdraw: { title: "Release collateral", success: "Collateral released" },
};

const pages = [
  { key: "markets", label: "Markets" },
  { key: "portfolio", label: "Portfolio" },
  { key: "about", label: "About" },
] as const;
const unix = () => Math.floor(Date.now() / 1000);
const message = (error: unknown) =>
  error instanceof Error
    ? "shortMessage" in error
      ? String(error.shortMessage)
      : error.message
    : "Something went wrong.";

function toHolding(position: Position, deployment: Deployment): Holding {
  return {
    id: position.id,
    side:
      position.debt ||
      position.collateral.some((c) => c.assets) ||
      !position.credit
        ? "borrow"
        : "lend",
    debt: position.debt,
    credit: position.credit,
    collateral:
      position.collateral.find(
        (entry) => entry.token === deployment.wrappedCollateral,
      )?.assets ?? 0n,
    maturity: Number(position.market.maturity),
    redeemable: position.redeemable,
  };
}

type ColorMode = "light" | "dark";

function MidnightBrand() {
  return (
    <span className="terminal-mark">
      <img
        src="/brand/icon-midnight.png"
        alt="Midnight"
        width={28}
        height={28}
      />
    </span>
  );
}

function TerminalHeader({
  screen = "markets",
  theme,
  toggleTheme,
  children,
}: {
  screen?: Screen;
  theme: ColorMode;
  toggleTheme: () => void;
  children: ReactNode;
}) {
  const headerRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    const root = document.documentElement;
    const previous = root.style.getPropertyValue("--app-header-height");
    const measure = () => {
      root.style.setProperty("--app-header-height", `${header.offsetHeight}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => {
      observer.disconnect();
      if (previous) root.style.setProperty("--app-header-height", previous);
      else root.style.removeProperty("--app-header-height");
    };
  }, []);
  return (
    <header ref={headerRef} className="terminal-topbar">
      <button
        className="terminal-brand"
        type="button"
        onClick={() => setScreen("markets")}
        aria-label="Midnight home"
      >
        <MidnightBrand />
      </button>
      <nav className="terminal-nav" aria-label="Primary">
        {pages.map(({ key, label }) => (
          <button
            type="button"
            key={key}
            aria-current={screen === key ? "page" : undefined}
            aria-label={label}
            onClick={() => setScreen(key)}
          >
            <span>{label}</span>
          </button>
        ))}
      </nav>
      <div className="top-actions">
        <button
          className="theme-toggle icon-button"
          type="button"
          aria-label={
            theme === "dark" ? "Switch to light theme" : "Switch to dark theme"
          }
          onClick={toggleTheme}
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="size-4.5"
            aria-hidden="true"
          >
            <path stroke="none" d="M0 0h24v24H0z" fill="none" />
            <path d="M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0 -18 0" />
            <path d="M12 3l0 18" />
            <path d="M12 9l4.65 -4.65" />
            <path d="M12 14.3l7.37 -7.37" />
            <path d="M12 19.6l8.85 -8.85" />
          </svg>
        </button>
        <ClickSoundToggle />
        {children}
      </div>
    </header>
  );
}

type MarketRoute = ReturnType<typeof useMarketRoute>;

const baseTradingNoticeStorageKey = "midnight-base-trading-notice-dismissed";

function BaseTradingNotice({ loading = false }: { loading?: boolean }) {
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(baseTradingNoticeStorageKey) === baseProduct;
    } catch {
      return false;
    }
  });

  if (dismissed) return null;

  return (
    <div
      className="relative border-b border-border bg-(--warning-background) px-10 py-2 text-center text-label text-(color:--warning-foreground)"
      role={loading ? undefined : "note"}
      aria-hidden={loading || undefined}
    >
      <span className={loading ? "invisible" : undefined}>
        Base mainnet · Real funds · Unaudited v4 ·{" "}
        <a
          className="underline"
          href={`https://basescan.org/address/${baseProduct}`}
          target="_blank"
          rel="noreferrer"
        >
          {short(baseProduct)}
        </a>{" "}
        · Check each approval and signature. Product authorization persists.
      </span>
      {loading ? (
        <Skeleton className="absolute inset-x-0 top-1/2 mx-auto h-3 w-3/4 max-w-md -translate-y-1/2" />
      ) : (
        <Button
          aria-label="Dismiss Base mainnet warning"
          className="absolute top-1/2 right-2 -translate-y-1/2"
          size="icon"
          variant="ghost"
          onClick={() => {
            setDismissed(true);
            try {
              localStorage.setItem(baseTradingNoticeStorageKey, baseProduct);
            } catch {
              // Dismissal still applies while this notice is mounted.
            }
          }}
        >
          <X aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}

function RoutedMarket({ route }: { route: NonNullable<MarketRoute> }) {
  const { market, status } = route;
  if (!market)
    return (
      <div className="workspace book-empty holdings-empty" role="status">
        <strong>{status}</strong>
        <Button variant="outline" onClick={() => navigateMarket()}>
          Back to markets
        </Button>
      </div>
    );
  return (
    <TradingMarket
      key={`${market.chainId}/${market.id}`}
      selected={market}
      chainId={market.chainId}
      network={market.chainId === 8453 ? "Base" : "Ethereum"}
    />
  );
}

function App(props: { theme: ColorMode; toggleTheme: () => void }) {
  if (useScreen() === "about") {
    return (
      <>
        <TerminalHeader {...props} screen="about">
          <WalletButton />
        </TerminalHeader>
        <About />
      </>
    );
  }
  return <TradingApp {...props} />;
}

function TradingApp(props: { theme: ColorMode; toggleTheme: () => void }) {
  const registry = useQuery({
    queryKey: ["deployment-registry"],
    queryFn: async ({ signal }) => {
      const response = await request<
        Deployment[] | { chains: HostedChain[]; deployments: Deployment[] }
      >("/deployments?includeChains=1", { signal });
      const { chains, deployments } = Array.isArray(response)
        ? { chains: undefined, deployments: response }
        : response;
      if (!Array.isArray(deployments))
        throw new Error("Invalid deployment response.");
      return {
        chains,
        profiles: deployments.filter(
          (item) =>
            item.tenors.length &&
            item.product !== "0x0000000000000000000000000000000000000000" &&
            (liveChain(item.chainId) || anvilEnabled) &&
            canTrade(item),
        ),
      };
    },
    retry: false,
    refetchInterval: 30000,
  });
  const chains = registry.data?.chains;
  const requested = useSearchParams().get("chainId");
  const path = usePathname();
  // The hosted registry can include chains that the public web app does not list.
  const networksForView = new Set<number>(
    path === "/portfolio"
      ? []
      : anvilEnabled && !combinedFork
        ? markets.map((m) => m.chainId)
        : [base.id],
  );
  for (const chain of chains ?? []) {
    if (anvilEnabled || chain.chainId === base.id)
      networksForView.add(chain.chainId);
  }
  const forkChain =
    !chains && anvilEnabled
      ? registry.data?.profiles[0]?.canonicalChainId
      : undefined;
  const routeChain = combinedFork
    ? isCombinedForkRoute(requested)
      ? localChain.id
      : base.id
    : !anvilEnabled
      ? base.id
      : requested !== null
        ? Number(requested)
        : ((path === "/" ? forkChain : resolveMarket(path)?.chainId) ??
          networksForView.values().next().value);
  const selected = chains?.find((c) => c.chainId === routeChain);
  const profiles = registry.data?.profiles.filter(
    (d) => !chains || d.chainId === selected?.chainId,
  );
  const marketChain = routeChain === localChain.id ? 1 : routeChain;
  const route = useMarketRoute(path, marketChain);
  const { address: wallet } = useAccount();
  const openWallet = useOpenWallet();
  const screen = useScreen();
  const publicNetwork =
    (route?.market?.chainId ?? marketChain) === 1 ? "ethereum" : "base";
  const market = route?.market;
  const localRoute =
    !chains &&
    anvilEnabled &&
    market &&
    profiles?.some((d) => compatibleBook(market, d));
  const resolved = useQuery({
    queryKey: ["fork-market", market?.chainId, market?.id],
    enabled: !!localRoute,
    retry: false,
    staleTime: Infinity,
    queryFn: async ({ signal }) => {
      if (!market) throw new Error("Market unavailable");
      const { id } = await request<{ id: string }>("/dev/market", {
        signal,
        body: {
          chainId: market.chainId,
          tradingMarketId: market.id,
        },
      });
      const profiles = await request<Deployment[]>("/deployments", { signal });
      const match = profiles.find(
        (d) => d.id === id && compatibleBook(market, d),
      );
      if (!match)
        throw new Error("Fork deployment does not match this market.");
      return match;
    },
  });
  if (localRoute && resolved.isPending)
    return (
      <div className="terminal-shell">
        <TerminalHeader {...props}>
          <span className="network-picker">
            Anvil · {networkName(publicNetwork)}
          </span>
          <Button variant="outline" className="wallet-button" disabled>
            <span>Connect wallet</span>
          </Button>
        </TerminalHeader>
        <span className="sr-only" role="status">
          Loading {market.loan.symbol} / {market.collateral.symbol} on Anvil
        </span>
        <main className="trading-workspace" inert>
          <TradingMarket
            loading
            chainId={market.chainId}
            network={networkName(publicNetwork)}
          />
        </main>
      </div>
    );
  if (localRoute && resolved.data)
    return (
      <TerminalApp
        key={`${market.chainId}/${market.id}`}
        {...props}
        liveProfiles={[
          resolved.data,
          ...(profiles ?? []).filter((p) => p.id !== resolved.data.id),
        ]}
        route={route}
        executableRoute
      />
    );
  if (registry.isPending) {
    const pendingChain = {
      chainId: routeChain ?? 8453,
      id: String(routeChain ?? 8453),
      network: publicNetwork,
    } satisfies Pick<Deployment, "chainId" | "id" | "network">;
    return (
      <div className="terminal-shell">
        {pendingChain.chainId === 8453 && <BaseTradingNotice loading />}
        <TerminalHeader {...props} screen={screen}>
          <NetworkSelector
            profiles={[pendingChain]}
            deployment={pendingChain}
            disabled
            onChange={() => {}}
          />
          <WalletButton />
        </TerminalHeader>
        {screen === "portfolio" ? (
          <main className="workspace" aria-busy="true">
            <PortfolioView
              deployment={pendingChain}
              account={wallet ?? null}
              registryLoading
              refreshKey={0}
              busy=""
              onRefresh={() => {}}
              onConnect={() => openWallet("Connect")}
              onQuoteAction={() => {}}
              onPositionAction={() => {}}
            />
          </main>
        ) : (
          <main className="trading-workspace" aria-busy="true">
            {route ? (
              <RoutedMarket route={route} />
            ) : (
              <>
                <span className="sr-only" role="status">
                  Loading markets…
                </span>
                <TradingMarket
                  loading
                  chainId={pendingChain.chainId}
                  network={networkName(publicNetwork)}
                />
              </>
            )}
          </main>
        )}
      </div>
    );
  }
  const choices = Array.from(networksForView, (chainId) => ({
    chainId,
    id: String(chainId),
    network:
      chainId === 1 || chainId === localChain.id
        ? ("ethereum" as const)
        : ("base" as const),
  }));
  const selector = (disabled = false) => (
    <NetworkSelector
      profiles={choices}
      deployment={choices.find((p) => p.chainId === routeChain)}
      disabled={disabled}
      onChange={(id) => {
        const next = Number(id);
        if (location.pathname === "/portfolio") {
          history.pushState(null, "", `/portfolio?chainId=${next}`);
        } else navigateMarket(undefined, next);
      }}
    />
  );
  if (
    profiles?.length &&
    (!route ||
      profiles.some(
        (p) =>
          route.market &&
          compatibleBook(route.market, p) &&
          ((combinedFork && p.chainId === localChain.id) ||
            matchesProductMarket(p, route.market)),
      ))
  )
    return (
      <TerminalApp
        {...props}
        key={`${profiles[0].chainId}/${profiles[0].product}/${market?.id}/${wallet ?? ""}`}
        chainSelector={chains ? selector : undefined}
        liveProfiles={profiles}
        route={route}
        executableRoute={combinedFork && routeChain === localChain.id}
      />
    );
  return (
    <div className="terminal-shell">
      <TerminalHeader {...props} screen={screen}>
        {selector()}
        <WalletButton />
      </TerminalHeader>
      <main
        className={screen === "portfolio" ? "workspace" : "trading-workspace"}
      >
        {chains && !selected && screen === "portfolio" ? (
          <p role="alert">Choose a configured network.</p>
        ) : screen === "portfolio" && selected ? (
          <PortfolioView
            key={selected.chainId}
            deployment={selected}
            account={wallet ?? null}
            refreshKey={0}
            busy=""
            onRefresh={() => void queryClient.invalidateQueries()}
            onConnect={() => openWallet("Connect")}
            onQuoteAction={() => {}}
            onPositionAction={() => {}}
          />
        ) : screen === "portfolio" ? (
          <div className="workspace book-empty holdings-empty" role="status">
            <h1>Portfolio</h1>
            <p>
              Portfolio data is unavailable while the quote book is offline.
            </p>
            <Button variant="outline" onClick={() => void registry.refetch()}>
              Reconnect
            </Button>
          </div>
        ) : route ? (
          <>
            {localRoute && resolved.isError && (
              <p role="alert">{message(resolved.error)}</p>
            )}
            {publicNetwork === "base" && registry.isError && (
              <InlineNotice tone="error">
                Trading unavailable. {message(registry.error)}{" "}
                <Button
                  variant="outline"
                  onClick={() => void registry.refetch()}
                >
                  Reconnect
                </Button>
              </InlineNotice>
            )}
            <RoutedMarket route={route} />
          </>
        ) : (
          <>
            {" "}
            <TradingMarket
              key={publicNetwork}
              chainId={publicNetwork === "base" ? 8453 : 1}
              network={networkName(publicNetwork)}
            />
            <div className="workspace book-empty holdings-empty" role="status">
              <Orbit size={28} />
              <strong>Quote book unavailable</strong>
              <p>Check the quote API connection and reconnect.</p>
              {registry.isError ? <p>{message(registry.error)}</p> : null}
              <Button variant="outline" onClick={() => void registry.refetch()}>
                Reconnect
              </Button>
            </div>
          </>
        )}
      </main>
    </div>
  );
}

function TerminalApp({
  theme,
  toggleTheme,
  liveProfiles,
  route,
  chainSelector,
  executableRoute = false,
}: {
  chainSelector?: (disabled: boolean) => ReactNode;
  executableRoute?: boolean;
  route: MarketRoute;
  liveProfiles: Deployment[];
  theme: ColorMode;
  toggleTheme: () => void;
}) {
  const currentScreen = useScreen();
  const market = route?.market;
  const matchedProfile =
    market &&
    liveProfiles.find(
      (p) =>
        compatibleBook(market, p) &&
        ((combinedFork && p.chainId === localChain.id) ||
          matchesProductMarket(p, market)),
    );
  const productRoute = executableRoute || !!matchedProfile;
  const screen = route && !productRoute ? "markets" : currentScreen;
  const [active, setActive] = useState(
    matchedProfile?.id ?? liveProfiles[0].id,
  );
  const [portfolioProfile, setPortfolioProfile] = useState<Deployment>();
  const [tenor, setTerm] = useState(
    liveChain(liveProfiles[0].chainId) ? liveProfiles[0].tenors[0] : 30 * DAY,
  );
  const [refresh, setRefresh] = useState(0);
  const { address, connector, chainId: walletChain } = useAccount();
  const { switchChain } = useSwitchChain();
  const account = address ?? null;
  const openWallet = useOpenWallet();
  const [pending, setPending] = useState("");
  const [quoteDraft, setQuoteDraft] = useState<QuoteDraft>({});
  const [quoteOpen, setQuoteOpen] = useState(false);
  const [quoteState, setQuoteState] = useState<TransactionState>(reviewState);
  const [review, setReview] = useState<Review>();
  const withdrawFundsId = useId();
  const [fillReviewNotice, setFillReviewNotice] = useState<string>();
  const [reviewOpen, setReviewOpen] = useState(false);
  const [transaction, setTransaction] = useState<TransactionState>(reviewState);
  const reportTransaction = (next: TransactionState) =>
    setTransaction((previous) => retainTransactionSteps(previous, next));
  const reportQuoteTransaction = (next: TransactionState) =>
    setQuoteState((previous) => retainTransactionSteps(previous, next));
  const [, setActivity] = useState<Record<string, Activity[]>>({});
  const [holdings, setHoldings] = useState<Record<string, Holding[]>>({});
  const [positionSync, setPositionSync] = useState<{
    key: string;
    error?: string;
  }>();
  const [remote, setRemote] = useState<{
    key: string;
    book?: Book;
    error?: string;
  }>();

  const deployment =
    liveProfiles.find(({ id }) => id === active) ??
    (portfolioProfile?.id === active ? portfolioProfile : liveProfiles[0]);
  const isLive = liveChain(deployment.chainId);
  const supported = deployment.tenors.includes(tenor);
  const bookScope = `${active}/${tenor}/`;
  const bookKey = `${bookScope}${refresh}`;
  const holdingsKey = `${active}/${account ?? ""}`;
  const positionKey = `${holdingsKey}/${refresh}`;
  const positions = holdings[holdingsKey] ?? [];

  useEffect(() => {
    if (!supported) return;
    const controller = new AbortController();
    let latest = 0;
    const load = () => {
      const seq = ++latest;
      return readProductBook(deployment.id, tenor, controller.signal)
        .then((book) => {
          if (seq === latest && !controller.signal.aborted)
            setRemote({ key: bookKey, book });
        })
        .catch((error) => {
          if (seq === latest && !controller.signal.aborted)
            setRemote({ key: bookKey, error: message(error) });
        });
    };
    void load();
    const timer = isLive ? setInterval(load, 15000) : undefined;
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [deployment.id, tenor, bookKey, supported, isLive]);

  useEffect(() => {
    if (!account || isLive) return;
    const controller = new AbortController();
    type Balances = "debt" | "credit" | "collateral" | "redeemable";
    type WireHolding = Omit<Holding, Balances | "principal"> &
      Record<Balances, string> & { principal?: string | null };
    void request<WireHolding[]>(
      `/positions?deployment=${encodeURIComponent(deployment.id)}&wallet=${account}`,
      { signal: controller.signal },
    )
      .then((rows) => {
        if (controller.signal.aborted) return;
        const confirmed = rows.map((row) => ({
          ...row,
          debt: BigInt(row.debt),
          credit: BigInt(row.credit),
          principal: row.principal == null ? null : BigInt(row.principal),
          collateral: BigInt(row.collateral),
          redeemable: BigInt(row.redeemable),
        }));
        setHoldings((current) => {
          const ids = new Set(confirmed.map(({ id }) => id));
          return {
            ...current,
            [holdingsKey]: [
              ...confirmed,
              ...(current[holdingsKey] ?? []).filter(({ id }) => !ids.has(id)),
            ],
          };
        });
        setPositionSync({ key: positionKey });
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setPositionSync({
            key: positionKey,
            error: "Could not discover positions. Refresh to try again.",
          });
      });
    return () => controller.abort();
  }, [account, deployment.id, holdingsKey, positionKey, isLive]);

  const rawBook = remote?.key.startsWith(bookScope)
    ? (remote.book ?? null)
    : null;
  const selectedBlue =
    productRoute &&
    route?.market?.id.toLowerCase() ===
      deployment.tradingMarketId.toLowerCase() &&
    route?.market?.loanToken.toLowerCase() ===
      deployment.loanToken.toLowerCase() &&
    route.market.collateralToken.toLowerCase() ===
      deployment.wrappedCollateral.toLowerCase()
      ? route.market
      : undefined;
  const blueId = selectedBlue?.id ?? deployment.tradingMarketId;
  const blueParams = useQuery({
    queryKey: ["fork-blue-params", deployment.id, blueId],
    enabled: anvilEnabled && !isLive && !!blueId,
    staleTime: Infinity,
    retry: false,
    queryFn: async () => {
      const params = await readBlueMarket(
        clientFor("/api/dev/rpc"),
        fixedHex(networks[deployment.network].blue, 20),
        fixedHex(blueId, 32),
        deployment.loanToken,
      );
      if (params.collateralToken !== deployment.wrappedCollateral)
        throw new Error("Blue collateral does not match this market.");
      return params.lltv.toString();
    },
  });
  // Static display configuration must never supply transaction health inputs.
  const blueLltv = blueParams.data ?? deployment.lltv;
  const book =
    rawBook?.collateralPricing && blueLltv !== undefined
      ? {
          ...rawBook,
          collateralPricing: { ...rawBook.collateralPricing, blueLltv },
        }
      : rawBook;
  const loading = supported && remote?.key !== bookKey;
  const error = !supported
    ? "No book for this tenor."
    : remote?.key === bookKey
      ? (remote.error ?? "")
      : "";

  async function acquireAccount(): Promise<WalletSession> {
    if (!account || !connector) throw new Error("Connect a wallet first.");
    const provider =
      (await connector.getProvider()) as WalletSession["provider"];
    return { account, provider };
  }

  const { data: funds, isPending: fundsLoading } = useQuery({
    queryKey: ["wallet-funds", deployment.id, account, refresh],
    refetchInterval: 15000,
    enabled: canTrade(deployment) && Boolean(account && connector),
    queryFn: async () => readWalletFunds(deployment, await acquireAccount()),
    retry: false,
  });

  const reviewedLendSource =
    review?.kind === "fill"
      ? (review.input.source ?? { type: "wallet" as const })
      : { type: "wallet" as const };
  const reviewFunding = useLendSource({
    deployment,
    account,
    blueMarket:
      reviewedLendSource.type === "blue"
        ? reviewedLendSource.market
        : (blueId ?? ""),
    initialSource: reviewedLendSource.type,
    initialSalt:
      reviewedLendSource.type === "blue" ? reviewedLendSource.salt : undefined,
    tenor: review?.kind === "fill" ? review.input.row.tenor : tenor,
    balance: funds?.loan,
    enabled: reviewOpen && review?.kind === "fill" && !review.input.row.buy,
    scopeKey:
      reviewOpen && review?.kind === "fill"
        ? `${review.input.row.id}/${reviewedLendSource.type}/${reviewedLendSource.type === "blue" ? reviewedLendSource.salt : ""}`
        : "closed",
  });
  const lendFundingValid =
    review?.kind !== "fill" ||
    review.input.row.buy ||
    canFundLend(reviewedLendSource, review.input.assets, reviewFunding);

  function promptWallet() {
    openWallet("Connect");
  }

  function refreshLendFunding() {
    void queryClient.invalidateQueries({ queryKey: ["lend-blue-balances"] });
    void queryClient.invalidateQueries({ queryKey: ["lend-wallet-reserved"] });
  }

  function record(title: string, detail: string, hash?: Hex) {
    setActivity((current) => ({
      ...current,
      [holdingsKey]: [
        { id: uid(), title, detail, time: unix(), hash },
        ...(current[holdingsKey] ?? []),
      ],
    }));
  }

  function saveHolding(key: string, holding: Holding) {
    setHoldings((current) => ({
      ...current,
      [key]: [
        holding,
        ...(current[key] ?? []).filter((entry) => entry.id !== holding.id),
      ],
    }));
  }

  async function beginReview(action: Review) {
    if (pending) return;
    if (!account) {
      promptWallet();
      return;
    }
    setTransaction(reviewState);
    setFillReviewNotice(undefined);
    toast.close();
    setReview(action);
    setReviewOpen(true);
    if (action.kind === "fill") {
      setPending("Validating matching quotes…");
      reportTransaction({
        phase: "preparing",
        detail:
          "Checking current quote funding and finding an available match.",
      });
      try {
        const fresh = await refreshFillReview(action.input);
        setReview({ kind: "fill", input: fresh });
        setTransaction(reviewState);
      } catch (error) {
        reportTransaction(transactionError(error));
      } finally {
        setPending("");
      }
    }
  }

  async function refreshFillReview(input: FillInput) {
    const session = await acquireAccount();
    const result = await validateFill(deployment, session.account, input);
    const checked = new Map(result.checked.map((row) => [row.id, row]));
    setRemote((current) =>
      current?.key.startsWith(bookScope) && current.book
        ? {
            ...current,
            book: {
              ...current.book,
              ...(result.collateralPricing
                ? { collateralPricing: result.collateralPricing }
                : {}),
              bids: current.book.bids.map((row) => checked.get(row.id) ?? row),
              asks: current.book.asks.map((row) => checked.get(row.id) ?? row),
            },
          }
        : current,
    );
    if (!result.input)
      throw new Error(
        "No available quote can fill this amount. Reduce the amount or try again later.",
      );
    if (result.input.row.buy) {
      const health = borrowHealthFactor(
        result.input.units,
        result.input.collateral,
        {
          snapshot: result.snapshot,
          bids: [],
          asks: [],
          collateralPricing: result.collateralPricing
            ? {
                ...result.collateralPricing,
                blueLltv,
              }
            : null,
        },
      );
      if (health === null || health < MIN_BORROW_HEALTH_FACTOR)
        throw new Error(
          "The current match requires more collateral. Close this review and increase collateral or reduce the borrow amount.",
        );
    }
    if (fillTermsChanged(input, result.input)) {
      setFillReviewNotice(
        "The available match changed. Review the updated rate and amounts before confirming.",
      );
    }
    return result.input;
  }

  async function syncHolding(
    session: WalletSession,
    id: Hex,
    side?: Holding["side"],
  ) {
    try {
      const holding = toHolding(
        await readPosition(deployment, session, id),
        deployment,
      );
      saveHolding(`${deployment.id}/${session.account}`, {
        ...holding,
        side: side ?? holding.side,
      });
      return true;
    } catch {
      return false;
    }
  }

  async function executeFill({
    row,
    units,
    assets,
    collateral,
    source,
  }: FillInput) {
    if (
      !row.buy &&
      !canFundLend(source ?? { type: "wallet" }, assets, reviewFunding)
    )
      throw new Error(
        "Selected lending source has insufficient available funds.",
      );
    const session = await acquireAccount();
    const result = await fillQuote(
      deployment,
      session,
      row.id,
      units,
      assets,
      collateral,
      reportTransaction,
      row.buy ? undefined : (source ?? { type: "wallet" }),
      row,
    );
    reportTransaction({
      phase: "syncing",
      detail: "Reading your position from Midnight.",
      hash: result.hash,
    });
    const id = result.id;
    record(
      "Quote filled",
      id ? `Market ${short(id)}` : "Transaction confirmed.",
      result.hash,
    );
    setRefresh((value) => value + 1);
    const synced =
      !!id && (await syncHolding(session, id, row.buy ? "borrow" : "lend"));
    reportTransaction({
      phase: "success",
      hash: result.hash,
      detail: synced
        ? "Quote filled. Your position is ready."
        : id
          ? `Quote filled. Look up market ${id} in My positions.`
          : "Transaction confirmed. The receipt did not provide a market ID.",
    });
  }

  async function createQuote(input: QuoteInput) {
    if (pending) return;
    reportQuoteTransaction({
      phase: "preparing",
      detail: "Checking the quote terms and funding.",
    });
    setPending("Publishing quote…");
    try {
      const { id, matching } = await publishQuote(
        deployment,
        await acquireAccount(),
        input,
        reportQuoteTransaction,
      );
      setTerm(input.tenor);
      setRefresh((value) => value + 1);
      const hash = matching?.hashes.at(-1);
      let title = "Quote published";
      let status = "Your quote is published and available in My quotes.";
      if (hash) {
        title = "Quote matched";
        status =
          "Automatic fill confirmed. Check My quotes for the remaining amount.";
        const quote = await request<{
          state: { consumed: string; remaining: string };
        }>(
          `/quotes/${id}?deployment=${encodeURIComponent(deployment.id)}`,
        ).catch(() => undefined);
        if (quote) {
          const quantity = (raw: string) =>
            `${formatTokenUnits(raw, deployment.loanDecimals)} ${deployment.loanSymbol}`;
          status = `Automatically filled ${quantity(quote.state.consumed)}. ${quantity(quote.state.remaining)} remaining.`;
        }
      }
      if (matching?.failed) {
        title = "Quote published";
        status =
          "Published. Some matches could not be confirmed. Check My quotes before retrying.";
      }
      reportQuoteTransaction({ phase: "success", detail: status, hash });
      const detail = `${input.tenor / DAY}-day ${input.buy ? "lend bid" : "borrow ask"} · ${short(id)}`;
      record(title, detail, hash);
      toast.add({
        title,
        description: hash || matching?.failed ? status : detail,
        type: matching?.failed ? "warning" : "success",
      });
    } catch (error) {
      reportQuoteTransaction(transactionError(error));
    } finally {
      // A Blue deposit can succeed even if signing or publishing fails.
      setRefresh((value) => value + 1);
      refreshLendFunding();
      void queryClient.invalidateQueries({
        queryKey: ["borrow-wallet-funding"],
      });
      setPending("");
    }
  }

  async function actOnPosition(
    holding: Holding,
    operation: PositionAction,
    assets?: bigint,
  ) {
    const { id } = holding;
    const releasesCollateral = operation === "repay" && holding.collateral > 0n;
    const label = releasesCollateral
      ? "Debt repaid and collateral released"
      : positionActions[operation].success;
    const session = await acquireAccount();
    const hash = await closePosition(
      deployment,
      session,
      id,
      operation,
      reportTransaction,
      assets ??
        (operation === "redeem"
          ? holding.redeemable
          : operation === "withdraw"
            ? holding.collateral
            : undefined),
      operation === "repay" ? holding.collateral : undefined,
    );
    record(label, `Market ${short(id)}`, hash);
    setRefresh((value) => value + 1);
    reportTransaction({
      phase: "syncing",
      detail: "Reading your updated position from Midnight.",
      hash,
    });
    const synced =
      (isLive && operation === "repay") ||
      (await syncHolding(session, id, holding.side));
    reportTransaction({
      phase: "success",
      detail: synced
        ? `${label}.`
        : `${label}. Look up market ${id} to refresh its balances.`,
      hash,
    });
  }

  async function actOnQuote(row: QuoteRow, operation: QuoteAction) {
    const title = quoteActions[operation].success;
    const hash = await manageQuote(
      deployment,
      await acquireAccount(),
      row.id,
      operation,
      reportTransaction,
    );
    setRefresh((value) => value + 1);
    const detail = `${title}. Quote ${short(row.id)}.`;
    record(title, detail, hash);
    reportTransaction({ phase: "success", detail, hash });
  }

  async function confirmReview() {
    if (
      !review ||
      pending ||
      (review.kind === "position" && review.positionCheck) ||
      (review.kind === "blue-withdrawal" && !review.preview)
    )
      return;
    if (
      review.kind === "position" &&
      (hasPositionAmount(review.operation) || review.operation === "repay") &&
      !positionAmount
    )
      return;
    if (transaction.phase !== "review") {
      setTransaction(reviewState);
      return;
    }
    setPending("Processing transaction…");
    reportTransaction({
      phase: "preparing",
      detail: "Checking your wallet and the current market state.",
    });
    try {
      if (review.kind === "fill") {
        const fresh = await refreshFillReview(review.input);
        if (fillTermsChanged(review.input, fresh)) {
          setReview({ kind: "fill", input: fresh });
          setTransaction(reviewState);
          return;
        }
        await executeFill(fresh);
      } else if (review.kind === "position") {
        await actOnPosition(
          review.holding,
          review.operation,
          positionAmount || undefined,
        );
      } else if (review.kind === "match") {
        const hash = await matchQuotes(
          deployment,
          await acquireAccount(),
          review.match,
          reportTransaction,
        );
        reportTransaction({
          phase: "success",
          hash,
          detail: "Both signed orders settled on Base.",
        });
        setRefresh((v) => v + 1);
      } else if (review.kind === "blue-withdrawal") {
        const session = await acquireAccount();
        if (session.account.toLowerCase() !== review.recipient.toLowerCase())
          throw new Error(
            "The receiving wallet changed. Reopen the withdrawal to review the new wallet.",
          );
        const hash = await withdrawBlueSupply(
          deployment,
          session,
          review.marketId,
          review.deposit,
          reportTransaction,
          review.preview?.shares,
        );
        setRefresh((value) => value + 1);
        reportTransaction({
          phase: "success",
          detail: "Morpho Blue funds returned to your wallet.",
          hash,
        });
      } else await actOnQuote(review.row, review.operation);
    } catch (error) {
      reportTransaction(transactionError(error));
      setRefresh((value) => value + 1);
    } finally {
      setPending("");
      void queryClient.invalidateQueries();
    }
  }

  function openQuote(draft: QuoteDraft = {}) {
    if (!account) {
      promptWallet();
      return;
    }
    setQuoteDraft(draft);
    setQuoteState(reviewState);
    setQuoteOpen(true);
  }

  const collateralAmount = (value: bigint) => (
    <TokenAmount
      exact={formatUnits(value, deployment.collateralDecimals)}
      symbol={deployment.collateralSymbol}
    />
  );
  const quoteAmount = (value: bigint) =>
    `${display(value, deployment.loanDecimals, true)} ${deployment.loanSymbol}`;
  let hero: TransactionHero | undefined;
  const cancellationReview =
    review?.kind === "quote" && review.operation !== "withdraw-blue"
      ? review
      : undefined;
  const positionReview = review?.kind === "position" ? review : undefined;
  const managingPosition = positionReview?.holding.side === "borrow";
  const manageTab =
    positionReview?.operation === "add-collateral"
      ? "add-collateral"
      : positionReview?.operation === "remove-collateral" ||
          positionReview?.operation === "withdraw"
        ? "remove-collateral"
        : "repayment";
  const positionCheck = positionReview?.positionCheck;
  const positionControlsDisabled =
    !!pending || !!positionCheck || transaction.phase !== "review";
  const positionUnavailable =
    !!positionReview &&
    (((positionReview.operation === "repay" ||
      positionReview.operation === "repay-partial") &&
      !positionReview.holding.debt) ||
      ((positionReview.operation === "remove-collateral" ||
        positionReview.operation === "withdraw") &&
        !positionReview.holding.collateral));
  const repayingAmount =
    positionReview?.operation === "repay" ||
    positionReview?.operation === "repay-partial";
  const editingPosition =
    positionReview &&
    (hasPositionAmount(positionReview.operation) || repayingAmount);
  const positionDecimals = repayingAmount
    ? deployment.loanDecimals
    : deployment.collateralDecimals;
  const positionSymbol = repayingAmount
    ? deployment.loanSymbol
    : deployment.collateralSymbol;
  const repaymentMaximum = positionReview
    ? funds && funds.loan < positionReview.holding.debt
      ? funds.loan
      : positionReview.holding.debt
    : 0n;
  const positionMaximum = repayingAmount
    ? repaymentMaximum
    : positionReview?.operation === "remove-collateral"
      ? positionReview.holding.collateral
      : positionReview?.operation === "add-collateral"
        ? funds?.collateral
        : undefined;
  const positionBalance = repayingAmount ? funds?.loan : positionMaximum;
  const positionRangeMaximum =
    repayingAmount && !funds ? undefined : positionMaximum;
  const positionAmount = editingPosition
    ? positionActionAmount(
        positionReview.amount ?? "",
        positionDecimals,
        positionMaximum,
      )
    : 0n;
  const releasesCollateral =
    positionReview?.operation === "repay" &&
    positionAmount > 0n &&
    positionReview.holding.collateral > 0n;
  const positionShare = positionAmountShare(
    positionAmount,
    positionRangeMaximum,
  );
  function updatePositionAmount(amount: string) {
    if (!positionReview || positionControlsDisabled) return;
    setReview({
      ...positionReview,
      amount,
      operation: repayingAmount
        ? positionActionAmount(
            amount,
            positionDecimals,
            positionReview.holding.debt,
          ) === positionReview.holding.debt && positionReview.holding.debt > 0n
          ? "repay"
          : "repay-partial"
        : positionReview.operation,
    });
  }
  let title = "";
  let warning: string | undefined =
    review?.kind === "fill" ? fillReviewNotice : undefined;
  let warningDetail: string | undefined;
  let summary: TransactionSummaryItem[] = [];
  if (review?.kind === "fill") {
    const { row, units, assets, collateral } = review.input;
    title = row.buy ? "Review borrow" : "Review lend";
    hero = {
      label: row.buy ? "Borrowing" : "Principal amount",
      amount: row.buy
        ? formatTokenUnits(assets, deployment.loanDecimals)
        : display(assets, deployment.loanDecimals, true),
      symbol: deployment.loanSymbol,
    };
    summary = [
      ...(row.buy
        ? [
            {
              label: "Repay at maturity",
              value: `${formatTokenUnits(units, deployment.loanDecimals)} ${deployment.loanSymbol}`,
            },
          ]
        : []),
      ...(!row.buy
        ? [
            { label: "Face value at maturity", value: quoteAmount(units) },
            {
              label: "Lend from",
              value:
                reviewedLendSource.type === "blue" ? "Morpho Blue" : "Wallet",
            },
          ]
        : []),
      {
        label: "Fixed APR",
        value: row.buy ? (
          `${aprLabel(row)}%`
        ) : (
          <LendRateRow
            deployment={deployment}
            marketId={blueId}
            payment={assets}
            total={units}
            tenor={row.tenor}
            displayApr={`${aprLabel(row)}%`}
          />
        ),
      },
      ...(!row.buy
        ? [
            {
              label: "Interest at maturity",
              value: quoteAmount(units - assets),
            },
          ]
        : []),
      {
        label: `Maturity (${row.tenor / DAY}D)`,
        value: maturityDate(unix() + row.tenor, true),
      },
    ];
    if (row.buy) {
      const healthFactor = borrowHealthFactor(units, collateral, book);
      summary.push(
        {
          label: "Collateral to post",
          value: collateralAmount(collateral),
        },
        {
          label: "Health factor",
          value:
            healthFactor === null ? "Unavailable" : formatHealth(healthFactor),
          valueClassName: getHealthFactorColor(healthFactor),
        },
      );
    } else {
      warning = [
        fillReviewNotice,
        reviewedLendSource.type === "blue"
          ? "Withdraw from Blue, then lend in a separate transaction. If the fill fails, withdrawn funds remain in your wallet."
          : "Withdrawal depends on liquidity in this fixed-rate market.",
      ]
        .filter(Boolean)
        .join(" ");
    }
  } else if (review?.kind === "position") {
    const { holding, operation } = review;
    title = managingPosition
      ? "Manage position"
      : positionActions[operation].title;
    summary = [
      { label: "Market", value: short(holding.id) },
      {
        label:
          operation === "withdraw"
            ? "Collateral to release"
            : operation === "repay" || operation === "repay-partial"
              ? "Outstanding debt"
              : "Redeemable credit",
        value:
          operation === "withdraw"
            ? collateralAmount(holding.collateral)
            : quoteAmount(
                operation === "repay" || operation === "repay-partial"
                  ? holding.debt
                  : holding.redeemable,
              ),
      },
    ];
    if (operation === "add-collateral" || operation === "remove-collateral") {
      summary[1] = {
        label: "Posted collateral",
        value: collateralAmount(holding.collateral),
      };
    }
    if (releasesCollateral) {
      summary.push({
        label: "Collateral returned to your wallet",
        value: collateralAmount(holding.collateral),
      });
    }
    if (!managingPosition && editingPosition && positionAmount) {
      summary.push({
        label: "Amount",
        value: (
          <TokenAmount
            exact={formatUnits(positionAmount, positionDecimals)}
            symbol={positionSymbol}
          />
        ),
      });
    }
    if (operation === "remove-collateral")
      warning =
        "Removal must leave your position healthy. The current position and oracle price are checked before submission.";
  } else if (review?.kind === "match") {
    const { bid, ask, units, buyerAssets, sellerAssets } = review.match;
    const exact = (a: bigint) =>
      `${formatTokenUnits(a, deployment.loanDecimals)} ${deployment.loanSymbol}`;
    title = "Match signed orders";
    warning =
      "You pay Base gas. The makers settle at the lender’s tick under their signed authorizations.";
    summary = [
      { label: "Lender", value: bid.maker },
      { label: "Borrower", value: ask.maker },
      { label: "Lender pays", value: exact(buyerAssets) },
      { label: "Borrower receives", value: exact(sellerAssets) },
      { label: `Due in ${bid.tenor / DAY} days`, value: exact(units) },
    ];
  } else if (review?.kind === "quote") {
    const { row, operation } = review;
    if (operation !== "withdraw-blue") {
      title = quoteActions.cancel.title;
      ({ hero, summary, warning, warningDetail } = quoteCancellationDetails(
        row,
        deployment,
        operation,
      ));
    } else {
      title = quoteActions[operation].title;
      summary = [
        { label: "Quote", value: <HexTooltip value={row.id} /> },
        { label: "From", value: "Morpho Blue" },
        {
          label: "To",
          value: (
            <span>
              Your wallet · <HexTooltip value={row.maker} />
            </span>
          ),
        },
        { label: "Withdrawal", value: "Entire available deposit" },
      ];
      warning = "The withdrawal depends on available Morpho Blue liquidity.";
    }
  } else if (review?.kind === "blue-withdrawal") {
    title = quoteActions["withdraw-blue"].title;
    const { preview, previewError } = review;
    if (!previewError) {
      hero = {
        label: "Estimated amount",
        amount: formatTokenUnits(
          preview?.assets ?? review.deposit.assets,
          deployment.loanDecimals,
        ),
        symbol: deployment.loanSymbol,
      };
      warning = "Withdrawal depends on available Morpho Blue liquidity.";
    }
    summary = [
      {
        label: "From",
        value: `Morpho Blue · ${networkName(deployment.network)}`,
      },
      {
        label: "Blue deposit",
        value: <HexTooltip value={review.deposit.callback} />,
      },
      {
        label: "Shares",
        valueClassName: "tabular-nums",
        value: previewError
          ? "Unavailable"
          : `${(preview?.shares ?? review.deposit.shares).toLocaleString("en-US")} raw units`,
      },
      {
        label: "To",
        value: (
          <span>
            Your wallet · <HexTooltip value={review.recipient} />
          </span>
        ),
      },
    ];
  }

  const native = useLivePositions(
    deployment.chainId,
    screen === "markets" ? account : null,
    refresh,
  );
  async function beginBlueWithdrawal(
    profile: Deployment,
    marketId: Hex,
    deposit: BlueSupplyDeposit,
  ) {
    if (pending) return;
    if (!account) {
      promptWallet();
      return;
    }
    const options = blueWithdrawalQuery(profile, account, marketId, deposit);
    const cached = cachedBlueWithdrawal(queryClient, options, deposit);
    const action: Review = {
      kind: "blue-withdrawal",
      marketId,
      deposit,
      recipient: account,
      preview: cached,
    };
    setPortfolioProfile(profile);
    setActive(profile.id);
    void beginReview(action);
    if (cached) return;
    try {
      const preview = await queryClient.fetchQuery({
        ...options,
        staleTime: 0,
      });
      if (preview.callback.toLowerCase() !== deposit.callback.toLowerCase())
        throw new Error("Blue funding account changed.");
      setReview((current) =>
        current === action ? { ...action, preview } : current,
      );
    } catch (error) {
      const previewError =
        message(error) || "Could not preview the withdrawal.";
      setReview((current) =>
        current === action ? { ...action, previewError } : current,
      );
    }
  }
  async function beginPosition(
    profile: Deployment,
    holding: Holding,
    operation: PositionAction,
  ) {
    if (pending) return;
    if (isLive && holding.side === "borrow") {
      setPortfolioProfile(profile);
      setActive(profile.id);
      const action: Review = {
        kind: "position",
        holding,
        operation,
        positionCheck: { status: "checking" },
      };
      void beginReview(action);
      try {
        const fresh = toHolding(
          await readPosition(profile, await acquireAccount(), holding.id),
          profile,
        );
        if (fresh.side !== "borrow")
          throw new Error("Position changed. Refresh to continue.");
        setReview((current) =>
          current === action
            ? { kind: "position", holding: fresh, operation }
            : current,
        );
      } catch (error) {
        setReview((current) =>
          current === action
            ? {
                ...action,
                positionCheck: { status: "failed", detail: message(error) },
              }
            : current,
        );
      }
      return;
    }
    if (isLive) {
      setPending("Checking Midnight balances…");
      try {
        holding = toHolding(
          await readPosition(profile, await acquireAccount(), holding.id),
          profile,
        );
        if (holding.side === "lend") {
          if (!holding.redeemable)
            throw new Error("No redeemable liquidity yet.");
          operation = "redeem";
        } else if (operation === "redeem")
          throw new Error("Position changed. Refresh to continue.");
      } catch (error) {
        toast.add({
          title: "Cannot manage position",
          description: message(error),
          type: "error",
        });
        return;
      } finally {
        setPending("");
      }
    }
    setPortfolioProfile(profile);
    setActive(profile.id);
    beginReview({ kind: "position", holding, operation });
  }
  const positionPanel = (
    <MarketPositionsTable
      key={deployment.id}
      deployment={deployment}
      positions={isLive ? liveHoldings(deployment, native.data) : positions}
      book={book}
      connected={!!account}
      busy={pending}
      loading={
        !!account &&
        (isLive ? native.isPending : positionSync?.key !== positionKey)
      }
      error={
        isLive
          ? native.isError
            ? "Wallet positions unavailable. Refresh to retry."
            : native.data?.scope === "product"
              ? "Morpho unavailable. Showing Envio product positions."
              : undefined
          : positionSync?.key === positionKey
            ? positionSync.error
            : undefined
      }
      onConnect={promptWallet}
      onAction={beginPosition}
    />
  );

  return (
    <div className="terminal-shell">
      {isLive && canTrade(deployment) && <BaseTradingNotice />}
      <TerminalHeader screen={screen} theme={theme} toggleTheme={toggleTheme}>
        {chainSelector?.(!!pending || quoteOpen || reviewOpen) ?? (
          <NetworkSelector
            deployment={deployment}
            profiles={executableRoute ? [deployment] : liveProfiles}
            disabled={!!pending || quoteOpen || reviewOpen}
            onChange={setActive}
          />
        )}
        {isLive && canTrade(deployment) && account && walletChain !== 8453 && (
          <Button
            disabled={!!pending}
            onClick={() =>
              switchChain(
                { chainId: 8453 },
                {
                  onError: (e) =>
                    toast.add({
                      title: "Switch to Base",
                      description: message(e),
                      type: "error",
                    }),
                },
              )
            }
          >
            Switch to Base
          </Button>
        )}
        <WalletButton disabled={!!pending || quoteOpen || reviewOpen} />
      </TerminalHeader>
      <main
        className={screen === "markets" ? "trading-workspace" : "workspace"}
      >
        {route && !productRoute ? (
          <RoutedMarket route={route} />
        ) : screen === "markets" ? (
          selectedBlue ? (
            <MarketView
              key={deployment.id}
              selectedMarket={selectedBlue}
              refreshKey={refresh}
              {...{ deployment, tenor, book, loading, error, account }}
              setTenor={setTerm}
              busy={pending}
              onRefresh={() => {
                setRefresh((value) => value + 1);
                refreshLendFunding();
              }}
              onCreate={openQuote}
              positionsPanel={positionPanel}
              funds={funds}
              onConnect={promptWallet}
              onQuoteAction={(row, operation) =>
                beginReview({ kind: "quote", row, operation })
              }
              onMatch={(match) => beginReview({ kind: "match", match })}
              onFill={(input) => beginReview({ kind: "fill", input })}
            />
          ) : (
            <TradingMarket
              chainId={deployment.canonicalChainId}
              network={networkName(deployment.network)}
            />
          )
        ) : null}
        {screen === "portfolio" ? (
          <PortfolioView
            key={`${deployment.chainId}/${account ?? ""}`}
            deployment={deployment}
            account={account}
            refreshKey={refresh}
            busy={pending}
            onRefresh={() => setRefresh((value) => value + 1)}
            onConnect={promptWallet}
            onPositionAction={beginPosition}
            withdrawalProfiles={liveProfiles}
            onBlueWithdraw={beginBlueWithdrawal}
            onQuoteAction={(profile, row, operation) => {
              setPortfolioProfile(profile);
              setActive(profile.id);
              beginReview({ kind: "quote", row, operation });
            }}
          />
        ) : null}
      </main>
      <QuoteDialog
        open={quoteOpen}
        initial={quoteDraft}
        book={book}
        deployment={deployment}
        marketId={selectedBlue?.id}
        account={account}
        loanBalance={funds?.loan}
        collateralBalance={funds?.collateral}
        tenor={tenor}
        busy={pending}
        state={quoteState}
        onClose={() => setQuoteOpen(false)}
        onPublish={(input) => void createQuote(input)}
      />
      <TransactionDialog
        open={reviewOpen}
        title={title}
        className={
          cancellationReview
            ? "cancel-quote-dialog"
            : review?.kind === "blue-withdrawal"
              ? "blue-withdrawal-dialog"
              : undefined
        }
        confirmLabel={
          cancellationReview
            ? quoteActions[cancellationReview.operation].title
            : review?.kind === "blue-withdrawal"
              ? review.preview || review.previewError
                ? "Withdraw"
                : "Checking…"
              : releasesCollateral
                ? "Repay and release collateral"
                : undefined
        }
        dismissLabel={cancellationReview ? "Go back" : undefined}
        summary={summary}
        hero={hero}
        warning={warning}
        warningDetail={warningDetail}
        state={transaction}
        chainId={deployment.chainId}
        busy={!!pending}
        actionDisabled={
          !lendFundingValid ||
          !!positionCheck ||
          positionUnavailable ||
          (review?.kind === "blue-withdrawal" && !review.preview) ||
          (!!editingPosition && !positionAmount)
        }
        navigation={
          managingPosition && positionReview ? (
            <Tabs
              className="terminal-account"
              variant="underline"
              value={manageTab}
              onValueChange={(tab) =>
                setReview({
                  ...positionReview,
                  operation: tab === "repayment" ? "repay-partial" : tab,
                  amount: "",
                })
              }
            >
              <TabsList
                className="terminal-account-tabs position-manage-tabs"
                aria-label="Manage position"
              >
                {(
                  [
                    ["add-collateral", "Add collateral"],
                    ["remove-collateral", "Remove collateral"],
                    ["repayment", "Repayment"],
                  ] as const
                ).map(([value, label]) => (
                  <TabsTrigger
                    key={value}
                    value={value}
                    id={`position-manage-panel-tab-${value}`}
                    aria-controls="position-manage-panel"
                    indicatorClassName="account-tab-indicator"
                    disabled={positionControlsDisabled}
                  >
                    {label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          ) : undefined
        }
        summaryPanel={
          managingPosition
            ? {
                id: "position-manage-panel",
                labelledBy: `position-manage-panel-tab-${manageTab}`,
              }
            : undefined
        }
        onClose={() => setReviewOpen(false)}
        onCloseComplete={() => setReview(undefined)}
        onConfirm={() => void confirmReview()}
        doneLabel={
          review?.kind === "quote" || review?.kind === "blue-withdrawal"
            ? "Done"
            : "View positions"
        }
        onDone={() => {
          setReviewOpen(false);
          if (review?.kind !== "quote") setScreen("portfolio");
        }}
      >
        {review?.kind === "blue-withdrawal" &&
          !review.preview &&
          (review.previewError ? (
            <InlineNotice tone="error">{review.previewError}</InlineNotice>
          ) : (
            <span className="sr-only" role="status">
              Checking the current deposit…
            </span>
          ))}
        {positionCheck?.status === "checking" && (
          <p className="position-amount-hint" role="status">
            Checking Midnight balances…
          </p>
        )}
        {positionCheck?.status === "failed" && (
          <InlineNotice tone="error">
            {positionCheck.detail} Close and reopen this position to try again.
          </InlineNotice>
        )}
        {cancellationReview?.row.buy &&
          cancellationReview.row.fundingSource === "blue" &&
          transaction.phase === "review" && (
            <Field
              orientation="horizontal"
              className="mt-2 min-h-10 gap-2"
              data-disabled={!!pending}
            >
              <Checkbox
                id={withdrawFundsId}
                disabled={!!pending}
                checked={cancellationReview.operation === "cancel-and-withdraw"}
                onCheckedChange={(checked) =>
                  setReview({
                    ...cancellationReview,
                    operation: checked ? "cancel-and-withdraw" : "cancel",
                  })
                }
              />
              <FieldLabel
                htmlFor={withdrawFundsId}
                className="min-h-10 cursor-pointer font-normal"
              >
                Withdraw Morpho Blue funds to my wallet
              </FieldLabel>
            </Field>
          )}
        {review?.kind === "fill" &&
          !review.input.row.buy &&
          transaction.phase === "review" &&
          !lendFundingValid && (
            <InlineNotice>
              {!reviewFunding.ready
                ? reviewFunding.wallet.isFetching ||
                  reviewFunding.blue.isFetching
                  ? "Checking the selected lending source…"
                  : "The selected lending source is unavailable. Close this review to choose another source or refresh."
                : "The selected source cannot fund this amount. Close this review to change the source or amount."}
            </InlineNotice>
          )}
        {managingPosition &&
          positionReview &&
          manageTab === "remove-collateral" &&
          !positionReview.holding.debt && (
            <label className="position-release-all">
              <input
                type="checkbox"
                disabled={
                  positionControlsDisabled || !positionReview.holding.collateral
                }
                checked={positionReview.operation === "withdraw"}
                onChange={(event) =>
                  setReview({
                    ...positionReview,
                    operation: event.target.checked
                      ? "withdraw"
                      : "remove-collateral",
                    amount: "",
                  })
                }
              />
              Release all collateral
            </label>
          )}
        {editingPosition && positionReview && (
          <div className="position-amount-field">
            <TicketAmount
              id="position-action-amount"
              label={repayingAmount ? "Repayment amount" : "Collateral amount"}
              symbol={positionSymbol}
              chainId={deployment.canonicalChainId}
              address={
                repayingAmount
                  ? deployment.loanToken
                  : deployment.wrappedCollateral
              }
              value={positionReview.amount ?? ""}
              onChange={updatePositionAmount}
              disabled={positionControlsDisabled || positionUnavailable}
              invalid={!!positionReview.amount && !positionAmount}
              describedBy="position-amount-hint"
              balance={
                <p className="position-available-balance">
                  {manageTab === "remove-collateral"
                    ? "Posted collateral"
                    : "Available balance"}
                  <span>
                    {positionBalance !== undefined ? (
                      <TokenAmount
                        exact={formatUnits(positionBalance, positionDecimals)}
                        symbol={positionSymbol}
                      />
                    ) : fundsLoading ? (
                      "Loading…"
                    ) : (
                      "Unavailable"
                    )}
                  </span>
                </p>
              }
              accessory={
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="position-amount-max"
                  disabled={
                    positionControlsDisabled ||
                    positionRangeMaximum === undefined ||
                    !positionRangeMaximum
                  }
                  onClick={() =>
                    positionRangeMaximum !== undefined &&
                    updatePositionAmount(
                      formatUnits(positionRangeMaximum, positionDecimals),
                    )
                  }
                >
                  Max
                </Button>
              }
            />
            <div className="amount-scale">
              <RangeSlider
                id="position-action-share"
                className="h-7"
                aria-label={`${manageTab === "repayment" ? "Repayment" : manageTab === "add-collateral" ? "Add collateral" : "Remove collateral"} percentage`}
                formatValueText={(percent) => `${percent}%`}
                value={positionShare}
                tickStep={25}
                tone="subtle"
                disabled={
                  positionControlsDisabled ||
                  positionRangeMaximum === undefined ||
                  !positionRangeMaximum
                }
                onValueChange={(percent) =>
                  positionRangeMaximum !== undefined &&
                  updatePositionAmount(
                    formatUnits(
                      positionAmountAtShare(positionRangeMaximum, percent),
                      positionDecimals,
                    ),
                  )
                }
              />
              <output htmlFor="position-action-share">{positionShare}%</output>
            </div>
            <p id="position-amount-hint" className="position-amount-hint">
              {repayingAmount && !positionReview.holding.debt ? (
                "No outstanding debt to repay."
              ) : releasesCollateral ? (
                "Repays your full debt and returns all posted collateral in the same transaction."
              ) : positionReview.operation === "repay" && positionAmount ? (
                "Repays your full outstanding debt."
              ) : positionMaximum !== undefined ? (
                <>
                  Enter an amount up to{" "}
                  <TokenAmount
                    exact={formatUnits(positionMaximum, positionDecimals)}
                    symbol={positionSymbol}
                  />
                  .
                </>
              ) : (
                `Enter the ${positionSymbol} amount to add from your wallet.`
              )}
              {positionReview.amount && !positionAmount
                ? ` Use a positive amount with at most ${positionDecimals} decimal places within the limit.`
                : ""}
            </p>
          </div>
        )}
        {managingPosition && positionReview && (
          <PositionPreview
            holding={positionReview.holding}
            operation={positionReview.operation}
            assets={positionAmount}
            invalid={!!positionReview.amount && !positionAmount}
            deployment={deployment}
            book={book}
          />
        )}
      </TransactionDialog>
    </div>
  );
}

const queryClient = new QueryClient();
export default function TerminalProviders() {
  const localWallet = isCombinedForkRoute(useSearchParams().get("chainId"));
  const [theme, setTheme] = useState<ColorMode>(() =>
    document.documentElement.dataset.theme === "dark" ? "dark" : "light",
  );
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    walletModal?.setThemeMode(theme);
    try {
      localStorage.setItem("midnight-theme", theme);
    } catch {
      // The selection still applies to the current page.
    }
  }, [theme]);
  return (
    <ClickSoundProvider>
      <WagmiProvider
        key={localWallet ? "fork" : "default"}
        config={localWallet ? (forkWagmiConfig ?? wagmiConfig) : wagmiConfig}
        reconnectOnMount
      >
        <QueryClientProvider client={queryClient}>
          <WalletDialogs local={localWallet}>
            <MotionConfig reducedMotion="user">
              <div className="app-layout">
                <Toaster />
                <App
                  theme={theme}
                  toggleTheme={() =>
                    setTheme((current) =>
                      current === "light" ? "dark" : "light",
                    )
                  }
                />
                <footer className="terminal-footer">
                  <div className="footer-links">
                    <a
                      href="https://x.com/saurabh_evm"
                      target="_blank"
                      rel="noreferrer"
                      aria-label="Built by saurabh_evm on X"
                    >
                      <span className="hidden min-[400px]:inline">
                        <span className="hidden sm:inline">Built by </span>
                        saurabh_evm
                      </span>
                      <svg
                        aria-hidden="true"
                        viewBox="0 0 24 24"
                        width="12"
                        height="12"
                        fill="currentColor"
                      >
                        <path d="M18.9 2H22l-7.6 8.7L23.3 22h-7l-5.5-7.2L4.5 22H1.4l8-9.2L.9 2h7.2l5 6.6zm-1.1 18h1.9L7.1 3.9h-2z" />
                      </svg>
                    </a>
                    <a
                      href="https://github.com/saurabhburade/morpho-midnight-termbook"
                      target="_blank"
                      rel="noreferrer"
                    >
                      GitHub <ArrowUpRight aria-hidden="true" size={14} />
                    </a>
                  </div>
                  <MorphoBadge theme={theme} />
                </footer>
              </div>
            </MotionConfig>
          </WalletDialogs>
        </QueryClientProvider>
      </WagmiProvider>
    </ClickSoundProvider>
  );
}
