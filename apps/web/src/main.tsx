import {
  ConnectButton,
  RainbowKitProvider,
  darkTheme,
  lightTheme,
  useConnectModal,
} from "@rainbow-me/rainbowkit";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { WagmiProvider, useAccount } from "wagmi";
import { Droplets, Moon, Orbit, Sun } from "lucide-react";
import { MotionConfig } from "motion/react";
import {
  type ReactNode,
  StrictMode,
  createElement,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import { formatUnits, type Hex } from "viem";
import {
  clientFor,
  fixture,
  networks,
} from "../../../packages/sdk/src/chain.ts";
import { readBlueMarket } from "../../../packages/sdk/src/blue.ts";
import { fixedHex } from "../../../packages/sdk/src/quote.ts";
import { MotionButton as Button } from "@/components/ui/motion-button";
import { Toaster, toast } from "@/components/ui/toast";
import {
  type Activity,
  ActivityView,
  type Holding,
  type PositionAction,
  PositionsView,
  QuoteDialog,
} from "./account-view";
import {
  type Book,
  type Deployment,
  type Network,
  type QuoteInput,
  type QuoteDraft,
  type QuoteRow,
  DAY,
  rollingMaturity,
  aprLabel,
  display,
  networkName,
  request,
  short,
  uid,
} from "./market";
import { type FillInput, MarketView } from "./market-view";
import { navigateMarket, useMarketRoute } from "./market-route";
import { TradingMarket } from "./trading-market";
import {
  TransactionDialog,
  type TransactionSummaryItem,
} from "./transaction-dialog";
import { borrowHealthFactor, getHealthFactorColor } from "./borrow-health";
import { NetworkSelector } from "./network-selector";
import {
  retainTransactionSteps,
  transactionError,
  type TransactionState,
} from "./transaction";
import {
  closePosition,
  fillQuote,
  manageQuote,
  publishQuote,
  readPosition,
  readWalletFunds,
  type Position,
} from "./wallet";
import { anvilEnabled, wagmiConfig, type WalletSession } from "./wallet-config";
import "@rainbow-me/rainbowkit/styles.css";
import "./style.css";
import "./terminal.css";

type Screen = "markets" | "positions" | "activity";
type QuoteAction = "cancel" | "withdraw-blue";
type Review =
  | { kind: "fill"; input: FillInput }
  | { kind: "position"; holding: Holding; operation: PositionAction }
  | { kind: "quote"; row: QuoteRow; operation: QuoteAction };

const reviewState = { phase: "review" } as const;
const positionActions = {
  repay: { title: "Repay debt", success: "Debt repaid" },
  redeem: { title: "Redeem credit", success: "Credit redeemed" },
  withdraw: { title: "Release collateral", success: "Collateral released" },
};

const pages = [
  { key: "markets", label: "Markets" },
  { key: "positions", label: "My positions" },
  { key: "activity", label: "Activity" },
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
    side: position.debt || !position.credit ? "borrow" : "lend",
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
  onNavigate,
  theme,
  toggleTheme,
  children,
}: {
  screen?: Screen;
  onNavigate?: (screen: Screen) => void;
  theme: ColorMode;
  toggleTheme: () => void;
  children: ReactNode;
}) {
  return (
    <header className="terminal-topbar">
      <button
        className="terminal-brand"
        type="button"
        disabled={!onNavigate}
        onClick={() => onNavigate?.("markets")}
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
            disabled={!onNavigate}
            onClick={() => onNavigate?.(key)}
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
          {theme === "dark" ? <Sun size={17} /> : <Moon size={17} />}
        </button>
        {children}
      </div>
    </header>
  );
}

type MarketRoute = ReturnType<typeof useMarketRoute>;

function RoutedMarket({ route }: { route: NonNullable<MarketRoute> }) {
  const { market, status } = route;
  if (route.pending)
    return <TradingMarket key={route.id} loading chainId={0} network="" />;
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
      key={market.id}
      selected={market}
      chainId={market.chainId}
      network={market.chainId === 8453 ? "Base" : "Ethereum"}
    />
  );
}

function App(props: { theme: ColorMode; toggleTheme: () => void }) {
  const route = useMarketRoute();
  const [preferredNetwork, setPublicNetwork] = useState<Network>("ethereum");
  const publicNetwork = route?.market
    ? route.market.chainId === 8453
      ? "base"
      : "ethereum"
    : preferredNetwork;
  const deployments = useQuery({
    queryKey: ["deployments"],
    queryFn: async ({ signal }) => {
      const available = await request<Deployment[]>("/deployments", { signal });
      if (!Array.isArray(available))
        throw new Error("Invalid deployment response.");
      return available.filter(
        (item) =>
          item.tenors.length &&
          item.product !== "0x0000000000000000000000000000000000000000",
      );
    },
    retry: false,
    refetchInterval: 30_000,
  });
  const market = route?.market;
  const localRoute =
    anvilEnabled &&
    market &&
    deployments.data?.some((d) => d.canonicalChainId === market.chainId);
  const resolved = useQuery({
    queryKey: [
      "fork-market",
      market?.chainId,
      market?.loanToken,
      market?.collateralToken,
    ],
    enabled: !!localRoute,
    retry: false,
    staleTime: Infinity,
    queryFn: async ({ signal }) => {
      if (!market) throw new Error("Market unavailable");
      const { id } = await request<{ id: string }>("/dev/market", {
        signal,
        body: {
          chainId: market.chainId,
          loanToken: market.loanToken,
          collateralToken: market.collateralToken,
        },
      });
      const profiles = await request<Deployment[]>("/deployments", { signal });
      const match = profiles.find(
        (d) =>
          d.id === id &&
          d.canonicalChainId === market.chainId &&
          d.loanToken.toLowerCase() === market.loanToken &&
          d.wrappedCollateral.toLowerCase() === market.collateralToken,
      );
      if (!match)
        throw new Error("Fork deployment does not match this market.");
      return match;
    },
  });
  if (localRoute && resolved.isPending)
    return (
      <div className="terminal-shell">
        <TerminalHeader {...props} onNavigate={() => navigateMarket()}>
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
        key={market.id}
        {...props}
        liveProfiles={[resolved.data]}
        route={route}
        executableRoute
      />
    );
  if (deployments.isPending)
    return (
      <div className="terminal-shell">
        <TerminalHeader {...props}>
          <span
            className="network-picker terminal-pending-network"
            aria-hidden="true"
          />
          <Button variant="outline" className="wallet-button" disabled>
            <span>Connect wallet</span>
          </Button>
        </TerminalHeader>
        {route ? (
          <main className="trading-workspace">
            <RoutedMarket route={route} />
          </main>
        ) : (
          <main className="workspace" aria-busy="true">
            <div className="book-empty holdings-empty" role="status">
              <Orbit size={28} />
              <strong>Connecting to the fork…</strong>
            </div>
          </main>
        )}
      </div>
    );
  if (deployments.data?.length)
    return (
      <TerminalApp
        {...props}
        liveProfiles={deployments.data}
        route={route}
        forkError={
          localRoute && resolved.isError
            ? message(resolved.error)
            : anvilEnabled && market && !localRoute
              ? "This network is not running on the local fork."
              : undefined
        }
      />
    );
  return (
    <div className="terminal-shell">
      <header className="terminal-topbar">
        <span className="terminal-brand">
          <MidnightBrand />
        </span>
        <div className="top-actions">
          <select
            aria-label="Market network"
            className="network-picker"
            value={publicNetwork}
            onChange={(event) => {
              if (route) navigateMarket();
              setPublicNetwork(
                event.target.value === "base" ? "base" : "ethereum",
              );
            }}
          >
            <option value="ethereum">Ethereum</option>
            <option value="base">Base</option>
          </select>
        </div>
      </header>
      <main className="trading-workspace">
        {route ? (
          <RoutedMarket route={route} />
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
              <strong>Fork unavailable</strong>
              <p>Start the local fork with pnpm dev:fork, then reconnect.</p>
              {deployments.isError ? <p>{message(deployments.error)}</p> : null}
              <Button
                variant="outline"
                onClick={() => void deployments.refetch()}
              >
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
  executableRoute = false,
  forkError,
}: {
  executableRoute?: boolean;
  forkError?: string;
  route: MarketRoute;
  liveProfiles: Deployment[];
  theme: ColorMode;
  toggleTheme: () => void;
}) {
  const [currentScreen, setScreen] = useState<Screen>("markets");
  const screen = route && !executableRoute ? "markets" : currentScreen;
  const [active, setActive] = useState(liveProfiles[0].id);
  const [tenor, setTerm] = useState(30 * DAY);
  const [refresh, setRefresh] = useState(0);
  const { address, addresses, connector } = useAccount();
  const account = address ?? null;
  const { openConnectModal } = useConnectModal();
  const [pending, setPending] = useState("");
  const [quoteDraft, setQuoteDraft] = useState<QuoteDraft>({});
  const [quoteOpen, setQuoteOpen] = useState(false);
  const [quoteInfo, setQuoteInfo] = useState("");
  const [quoteState, setQuoteState] = useState<TransactionState>(reviewState);
  const [review, setReview] = useState<Review>();
  const [reviewOpen, setReviewOpen] = useState(false);
  const [transaction, setTransaction] = useState<TransactionState>(reviewState);
  const reportTransaction = (next: TransactionState) =>
    setTransaction((previous) => retainTransactionSteps(previous, next));
  const reportQuoteTransaction = (next: TransactionState) =>
    setQuoteState((previous) => retainTransactionSteps(previous, next));
  const [activity, setActivity] = useState<Activity[]>([]);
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
    liveProfiles.find(({ id }) => id === active) ?? liveProfiles[0];
  const supported = deployment.tenors.includes(tenor);
  const bookScope = `${active}/${tenor}/`;
  const bookKey = `${bookScope}${refresh}`;
  const holdingsKey = `${active}/${account ?? ""}`;
  const positionKey = `${holdingsKey}/${refresh}`;
  const positions = holdings[holdingsKey] ?? [];

  useEffect(() => {
    if (!supported) return;
    const controller = new AbortController();
    void request<Book>(
      `/book?tenor=${tenor}&deployment=${encodeURIComponent(deployment.id)}`,
      { signal: controller.signal },
    )
      .then((book) => {
        if (!controller.signal.aborted) setRemote({ key: bookKey, book });
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setRemote({ key: bookKey, error: message(error) });
      });
    return () => controller.abort();
  }, [deployment.id, tenor, bookKey, supported]);

  useEffect(() => {
    if (!account) return;
    const controller = new AbortController();
    type Balances = "debt" | "credit" | "collateral" | "redeemable";
    type WireHolding = Omit<Holding, Balances> & Record<Balances, string>;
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
            error:
              "Could not discover positions. Refresh or look up a market ID.",
          });
      });
    return () => controller.abort();
  }, [account, deployment.id, holdingsKey, positionKey]);

  const rawBook = remote?.key.startsWith(bookScope)
    ? (remote.book ?? null)
    : null;
  const selectedBlue = executableRoute ? route?.market : undefined;
  const blueId =
    selectedBlue?.id ??
    (deployment.id === "anvil-ethereum" ? fixture.demoBlueMarket : undefined);
  const blueParams = useQuery({
    queryKey: ["fork-blue-params", deployment.id, blueId],
    enabled: anvilEnabled && !!blueId,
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
  // The selected Blue catalog carries the same raw LLTV for markets newer than the fork.
  const blueLltv = blueParams.data ?? selectedBlue?.lltvWad;
  const book =
    rawBook?.collateralPricing && blueLltv !== undefined
      ? {
          ...rawBook,
          collateralPricing: { ...rawBook.collateralPricing, blueLltv },
        }
      : rawBook;
  const loading = supported && remote?.key !== bookKey;
  const error = !supported
    ? "No fork book for this tenor."
    : remote?.key === bookKey
      ? (remote.error ?? "")
      : "";

  async function acquireAccount(): Promise<WalletSession> {
    if (!account || !connector) throw new Error("Connect a wallet first.");
    const provider =
      (await connector.getProvider()) as WalletSession["provider"];
    return { account, provider };
  }

  const { data: funds } = useQuery({
    queryKey: ["wallet-funds", deployment.id, account, refresh],
    enabled: Boolean(account && connector),
    queryFn: async () => readWalletFunds(deployment, await acquireAccount()),
    retry: false,
  });

  function promptWallet() {
    openConnectModal?.();
  }

  async function faucet() {
    if (!account || pending) return;
    setPending("Funding test wallet…");
    try {
      await toast.promise(
        request("/dev/faucet", {
          body: { address: account, deployment: deployment.id },
        }),
        {
          loading: {
            title: "Funding test wallet…",
            description: `Requesting test ${deployment.loanSymbol} and ${deployment.collateralSymbol} from Anvil.`,
          },
          success: {
            title: "Test wallet funded",
            description: `Your Anvil wallet has test ${deployment.loanSymbol} and ${deployment.collateralSymbol}.`,
          },
          error: (error) => ({
            title: "Wallet funding failed",
            description: message(error),
            priority: "high",
            timeout: 0,
          }),
        },
      );
      setRefresh((value) => value + 1);
    } catch {
      // The promise toast already displays the faucet error.
    } finally {
      setPending("");
    }
  }

  function record(title: string, detail: string, hash?: Hex) {
    setActivity((current) => [
      { id: uid(), title, detail, time: unix(), hash },
      ...current,
    ]);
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

  function beginReview(action: Review) {
    if (pending) return;
    if (!account) {
      promptWallet();
      return;
    }
    setTransaction(reviewState);
    toast.close();
    setReview(action);
    setReviewOpen(true);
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

  async function executeFill({ row, units, assets, collateral }: FillInput) {
    const session = await acquireAccount();
    const result = await fillQuote(
      deployment,
      session,
      row.id,
      units,
      assets,
      collateral,
      reportTransaction,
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
    setQuoteInfo("");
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
            `${formatUnits(BigInt(raw), deployment.loanDecimals)} ${deployment.loanSymbol}`;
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
      setPending("");
    }
  }

  async function lookup(market: string) {
    if (pending) return;
    if (!account) {
      promptWallet();
      return;
    }
    setPending("Reading position…");
    try {
      const session = await acquireAccount();
      const position = await readPosition(
        deployment,
        session,
        fixedHex(market.trim(), 32),
      );
      const holding = toHolding(position, deployment);
      if (!holding.debt && !holding.credit && !holding.collateral) {
        toast.add({
          title: "No open position",
          description:
            "This wallet has no outstanding balance in the selected market.",
          type: "info",
        });
        return;
      }
      saveHolding(`${deployment.id}/${session.account}`, holding);
    } catch (error) {
      toast.add({
        title: "Position lookup",
        description: message(error),
        type: "error",
        priority: "high",
        timeout: 0,
      });
    } finally {
      setPending("");
    }
  }

  async function actOnPosition(holding: Holding, operation: PositionAction) {
    const { id } = holding;
    const label = positionActions[operation].success;
    const session = await acquireAccount();
    const hash = await closePosition(
      deployment,
      session,
      id,
      operation,
      reportTransaction,
    );
    record(label, `Market ${short(id)}`, hash);
    setRefresh((value) => value + 1);
    reportTransaction({
      phase: "syncing",
      detail: "Reading your updated position from Midnight.",
      hash,
    });
    const synced = await syncHolding(session, id, holding.side);
    reportTransaction({
      phase: "success",
      detail: synced
        ? `${label}.`
        : `${label}. Look up market ${id} to refresh its balances.`,
      hash,
    });
  }

  async function actOnQuote(row: QuoteRow, operation: QuoteAction) {
    const title =
      operation === "cancel"
        ? "Quote cancelled"
        : "Morpho Blue funds withdrawn";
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
    if (!review || pending) return;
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
      if (review.kind === "fill") await executeFill(review.input);
      else if (review.kind === "position")
        await actOnPosition(review.holding, review.operation);
      else await actOnQuote(review.row, review.operation);
    } catch (error) {
      reportTransaction(transactionError(error));
      setRefresh((value) => value + 1);
    } finally {
      setPending("");
    }
  }

  function openQuote(draft: QuoteDraft = {}) {
    if (!account) {
      promptWallet();
      return;
    }
    setQuoteInfo("");
    setQuoteDraft({
      ...draft,
      ...(executableRoute
        ? { funding: "wallet" as const, blueMarket: route?.market?.id ?? "" }
        : {}),
    });
    setQuoteState(reviewState);
    setQuoteOpen(true);
  }

  async function copySalt(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setQuoteInfo("Funding salt copied.");
    } catch {
      setQuoteInfo(`Funding salt: ${value}`);
    }
  }

  const quoteAmount = (value: bigint) =>
    `${display(value, deployment.loanDecimals, true)} ${deployment.loanSymbol}`;
  let hero: { label: string; amount: string; symbol: string } | undefined;
  let title = "";
  let warning: string | undefined;
  let summary: TransactionSummaryItem[] = [];
  if (review?.kind === "fill") {
    const { row, units, assets, collateral } = review.input;
    title = row.buy ? "Review borrow" : "Review lend";
    hero = {
      label: row.buy ? "Borrowing" : "Lending",
      amount: row.buy
        ? formatUnits(assets, deployment.loanDecimals)
        : display(units, deployment.loanDecimals, true),
      symbol: deployment.loanSymbol,
    };
    summary = [
      {
        label: row.buy ? "Repay at maturity" : "Maximum payment",
        value: row.buy
          ? `${formatUnits(units, deployment.loanDecimals)} ${deployment.loanSymbol}`
          : quoteAmount(assets),
      },
      {
        label: "Market",
        value: `${deployment.loanSymbol} / ${deployment.collateralSymbol}`,
      },
      { label: "Fixed APR", value: `${aprLabel(row)}%` },
      { label: "Maturity", value: rollingMaturity(row.tenor) },
    ];
    if (row.buy) {
      const healthFactor = borrowHealthFactor(units, collateral, book);
      summary.push(
        {
          label: "Collateral to post",
          value: `${formatUnits(collateral, deployment.collateralDecimals)} ${deployment.collateralSymbol}`,
        },
        {
          label: "Health factor",
          value:
            healthFactor === null ? "Unavailable" : healthFactor.toFixed(2),
          valueClassName: getHealthFactorColor(healthFactor),
        },
      );
    } else {
      warning = "Withdrawal depends on liquidity in this fixed-rate market.";
    }
  } else if (review?.kind === "position") {
    const { holding, operation } = review;
    title = positionActions[operation].title;
    summary = [
      { label: "Market", value: short(holding.id) },
      {
        label:
          operation === "withdraw"
            ? "Collateral to release"
            : operation === "repay"
              ? "Outstanding debt"
              : "Redeemable credit",
        value:
          operation === "withdraw"
            ? `${formatUnits(holding.collateral, deployment.collateralDecimals)} ${deployment.collateralSymbol}`
            : quoteAmount(
                operation === "repay" ? holding.debt : holding.redeemable,
              ),
      },
    ];
  } else if (review?.kind === "quote") {
    const { row, operation } = review;
    title = operation === "cancel" ? "Cancel quote" : "Withdraw Blue funds";
    summary = [
      { label: "Quote", value: short(row.id) },
      { label: "Side", value: row.buy ? "Lend bid" : "Borrow ask" },
      { label: "Maturity", value: rollingMaturity(row.tenor) },
    ];
    warning =
      operation === "withdraw-blue"
        ? "The withdrawal depends on available Morpho Blue liquidity."
        : row.fundingSource === "blue"
          ? "This closes the remaining quote capacity. Withdraw unused funds from Morpho Blue after cancellation."
          : "This closes the remaining quote capacity. Existing positions follow their original terms.";
  }

  const positionPanel = (
    <PositionsView
      key={deployment.id}
      deployment={deployment}
      positions={positions}
      connected={!!account}
      busy={pending}
      loading={!!account && positionSync?.key !== positionKey}
      error={positionSync?.key === positionKey ? positionSync.error : undefined}
      onRefresh={() => setRefresh((value) => value + 1)}
      onConnect={promptWallet}
      onLookup={(id) => void lookup(id)}
      onAction={(id, operation) => {
        const holding = positions.find((entry) => entry.id === id);
        if (holding) beginReview({ kind: "position", holding, operation });
      }}
    />
  );
  const activityPanel = <ActivityView entries={activity} />;

  return (
    <div className="terminal-shell">
      <TerminalHeader
        screen={screen}
        onNavigate={(next) => {
          if (
            route &&
            (!executableRoute ||
              (next === "markets" && currentScreen === "markets"))
          )
            navigateMarket();
          setScreen(next);
        }}
        theme={theme}
        toggleTheme={toggleTheme}
      >
        {route?.pending ? (
          <span
            className="network-picker terminal-pending-network"
            aria-hidden="true"
          />
        ) : route?.market ? (
          <span className="network-picker">
            {executableRoute ? "Anvil · " : ""}
            {route.market.chainId === 8453 ? "Base" : "Ethereum"}
          </span>
        ) : (
          <NetworkSelector
            deployment={deployment}
            profiles={liveProfiles}
            disabled={!!pending}
            onChange={setActive}
          />
        )}
        {(!route || executableRoute) &&
        anvilEnabled &&
        connector?.id === "midnight-anvil" &&
        addresses &&
        addresses.length > 1 ? (
          <Button
            variant="outline"
            disabled={!!pending || quoteOpen || reviewOpen}
            onClick={() => {
              connector.onAccountsChanged([...addresses].reverse());
              setRefresh((value) => value + 1);
            }}
          >
            Switch test wallet
          </Button>
        ) : null}
        {(!route || executableRoute) &&
        anvilEnabled &&
        connector?.id === "midnight-anvil" &&
        (deployment.chainId === 31337 || deployment.chainId === 31338) ? (
          <Button
            variant="outline"
            className="faucet-button"
            aria-label="Get test tokens"
            onClick={() => void faucet()}
            disabled={!!pending}
          >
            <Droplets data-icon="inline-start" /> <span>Faucet</span>
          </Button>
        ) : null}
        <ConnectButton.Custom>
          {({ account, mounted, openAccountModal, openConnectModal }) => (
            <Button
              variant="outline"
              className="wallet-button"
              disabled={!mounted || !!pending}
              onClick={account ? openAccountModal : openConnectModal}
            >
              <span>{account?.displayName ?? "Connect wallet"}</span>
            </Button>
          )}
        </ConnectButton.Custom>
      </TerminalHeader>
      <main
        className={screen === "markets" ? "trading-workspace" : "workspace"}
      >
        {route && !executableRoute ? (
          <>
            {" "}
            {forkError && (
              <p className="midnight-note" role="status">
                {forkError}
              </p>
            )}
            <RoutedMarket route={route} />
          </>
        ) : screen === "markets" ? (
          <MarketView
            key={deployment.id}
            {...{ deployment, tenor, book, loading, error, account }}
            setTenor={setTerm}
            busy={pending}
            onRefresh={() => setRefresh((value) => value + 1)}
            onCreate={openQuote}
            positionsPanel={positionPanel}
            activityPanel={activityPanel}
            funds={funds}
            onConnect={promptWallet}
            onQuoteAction={(row, operation) =>
              beginReview({ kind: "quote", row, operation })
            }
            onFill={(input) => beginReview({ kind: "fill", input })}
          />
        ) : null}
        {screen === "positions" ? positionPanel : null}
        {screen === "activity" ? activityPanel : null}
      </main>
      <QuoteDialog
        open={quoteOpen}
        initial={quoteDraft}
        book={book}
        deployment={deployment}
        tenor={tenor}
        busy={pending}
        info={quoteInfo}
        state={quoteState}
        onClose={() => setQuoteOpen(false)}
        onPublish={(input) => void createQuote(input)}
        onCopy={(value) => void copySalt(value)}
      />
      <TransactionDialog
        open={reviewOpen}
        title={title}
        summary={summary}
        hero={hero}
        warning={warning}
        state={transaction}
        busy={!!pending}
        onClose={() => setReviewOpen(false)}
        onCloseComplete={() => setReview(undefined)}
        onConfirm={() => void confirmReview()}
        doneLabel={review?.kind === "quote" ? "Done" : "View positions"}
        onDone={() => {
          setReviewOpen(false);
          if (review?.kind !== "quote") setScreen("positions");
        }}
      />
    </div>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing application root");
const queryClient = new QueryClient();
const lightWalletTheme = lightTheme({
  accentColor: "#000",
  accentColorForeground: "#fff",
  borderRadius: "medium",
});
lightWalletTheme.fonts.body = "Inter, Arial, Helvetica, sans-serif";
lightWalletTheme.colors.modalBackground = "#fff";
lightWalletTheme.colors.modalText = "#000";
lightWalletTheme.colors.modalTextSecondary = "#666";
lightWalletTheme.colors.generalBorder = "rgb(0 0 0 / 9%)";
lightWalletTheme.radii.modal = "0.625rem";
const darkWalletTheme = darkTheme({
  accentColor: "#fafafa",
  accentColorForeground: "#101010",
  borderRadius: "medium",
});
darkWalletTheme.fonts.body = lightWalletTheme.fonts.body;
darkWalletTheme.colors.modalBackground = "#141414";
darkWalletTheme.colors.generalBorder = "rgb(255 255 255 / 7%)";
darkWalletTheme.radii.modal = lightWalletTheme.radii.modal;

function Providers() {
  const [theme, setTheme] = useState<ColorMode>(() =>
    localStorage.getItem("midnight-theme") === "dark" ? "dark" : "light",
  );
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("midnight-theme", theme);
  }, [theme]);
  return (
    <WagmiProvider config={wagmiConfig} reconnectOnMount>
      <QueryClientProvider client={queryClient}>
        <RainbowKitProvider
          theme={theme === "dark" ? darkWalletTheme : lightWalletTheme}
          modalSize="compact"
        >
          <MotionConfig reducedMotion="user">
            <Toaster />
            <App
              theme={theme}
              toggleTheme={() =>
                setTheme((current) => (current === "light" ? "dark" : "light"))
              }
            />
            <footer className="terminal-footer">
              {createElement("powered-by-morpho", {
                theme,
                placement: "bottom-right",
              })}
            </footer>
          </MotionConfig>
        </RainbowKitProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}

createRoot(root).render(
  <StrictMode>
    <Providers />
  </StrictMode>,
);
