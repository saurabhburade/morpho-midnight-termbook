import { useState } from "react";
import { useAccount } from "wagmi";
import { useQuery, skipToken } from "@tanstack/react-query";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/motion/tabs";
import { readMorpho } from "./morpho-api";
import { expiresIn, short } from "./market";
import { rateLabel } from "./book-depth";
import { assetLabel, fixedApr } from "./midnight-order";
import type { BlueMarket, MarketBook } from "./market-catalog";
import type { Draft } from "./midnight-ticket";
import { WAD } from "../../../packages/sdk/src/quote.ts";

type Offer = {
  units: string;
  market_id: string;
  offer: {
    group: string;
    maker: string;
    expiry: number;
    tick: number;
    buy: boolean;
  };
};
type Position = {
  market_id: string;
  debt: string;
  credit: string;
  collaterals: { token: string; amount: string }[];
};
const views = [
  ["quotes", "Market quotes"],
  ["mine", "My quotes"],
  ["positions", "My positions"],
];
async function rows<T>(
  route: string,
  params: Record<string, string>,
  signal: AbortSignal,
) {
  const result = await readMorpho<{ data: T[] }>(
    `/midnight/${route}`,
    new URLSearchParams(params),
    signal,
  );
  return result.data;
}
export function MidnightAccount({
  pair,
  pending,
  id,
  book,
  seconds,
  select,
}: {
  pair?: BlueMarket;
  pending: boolean;
  id?: string;
  book?: MarketBook;
  seconds: number;
  select: (draft: Draft) => void;
}) {
  const { address } = useAccount();
  const [view, setView] = useState("quotes");
  const offers = useQuery({
    queryKey: [
      "midnight-offers",
      pair?.chainId,
      id,
      view === "mine" ? address : "all",
    ],
    queryFn:
      id && view === "mine" && address
        ? ({ signal }) =>
            rows<Offer>(
              "takeable-offers",
              {
                maker: address,
                market_ids: id,
                chain_ids: String(pair?.chainId),
              },
              signal,
            )
        : id && view === "quotes"
          ? async ({ signal }) =>
              (
                await Promise.all(
                  ["bids", "asks"].map((side) =>
                    rows<Offer>(
                      `books/${id}/${side}/takeable-offers`,
                      {},
                      signal,
                    ),
                  ),
                )
              ).flat()
          : skipToken,
    refetchInterval: 30000,
    retry: false,
  });
  const positions = useQuery({
    queryKey: ["midnight-positions", pair?.chainId, id, address],
    queryFn:
      address && id && view === "positions"
        ? ({ signal }) =>
            rows<Position>(
              `users/${address}/positions`,
              { market_ids: id, chain_ids: String(pair?.chainId) },
              signal,
            )
        : skipToken,
    retry: false,
  });
  const money = (raw: string | bigint) =>
    pair ? assetLabel(raw, pair.loan.decimals) : "0.00";
  const query = view === "positions" ? positions : offers;
  const status = !id
    ? "No active Midnight market."
    : !address && (view === "mine" || view === "positions")
      ? "Connect your wallet to view this market."
      : query.isError
        ? "Market data unavailable."
        : null;
  const loading = pending || (!status && query.isPending);
  const headers =
    view === "positions"
      ? [
          "Credit",
          "Debt",
          pair ? `${pair.collateral.symbol} collateral` : "Collateral",
        ]
      : [
          "Side",
          "Fixed APR",
          pair ? `Available (${pair.loan.symbol})` : "Available",
          "Tick",
          "Expires",
          "Maker",
        ];
  const entries = !pair
    ? undefined
    : view === "positions"
      ? positions.data
          ?.filter((p) => p.market_id === id)
          .map((p) => ({
            key: p.market_id,
            cells: [
              money(p.credit),
              money(p.debt),
              assetLabel(
                p.collaterals.find(
                  (c) => c.token.toLowerCase() === pair.collateralToken,
                )?.amount ?? "0",
                pair.collateral.decimals,
              ),
            ],
          }))
      : offers.data
          ?.filter(
            (row) =>
              row.market_id === id &&
              (view !== "mine" ||
                row.offer.maker.toLowerCase() === address?.toLowerCase()),
          )
          .map(({ offer, units }) => {
            const level = (offer.buy ? book?.bids : book?.asks)?.find(
              (l) => l.tick === offer.tick,
            );
            const price = BigInt(level?.price ?? 0);
            const available = money((BigInt(units) * price) / WAD);
            return {
              key: `${offer.maker}-${offer.group}-${offer.tick}-${offer.buy}`,
              cells: [
                <button
                  key={offer.maker}
                  type="button"
                  disabled={!price}
                  className={offer.buy ? "bid-text" : "ask-text"}
                  title="Preview this amount at market prices"
                  onClick={() =>
                    select({
                      side: offer.buy ? "borrow" : "lend",
                      type: "market",
                      value: available,
                    })
                  }
                >
                  {offer.buy ? "Lend bid" : "Borrow ask"}
                </button>,
                rateLabel(fixedApr(price, seconds)),
                price ? available : "0.00",
                offer.tick,
                expiresIn(String(offer.expiry), Math.floor(Date.now() / 1000)),
                short(offer.maker),
              ],
            };
          });
  return (
    <Tabs
      variant="underline"
      className="terminal-account"
      value={view}
      onValueChange={setView}
    >
      <TabsList
        aria-label="Market account views"
        className="terminal-account-tabs"
      >
        {views.map(([value, label]) => (
          <TabsTrigger
            key={value}
            value={value}
            indicatorClassName="account-tab-indicator"
          >
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent key={view} value={view}>
        <div className="terminal-quotes">
          <table className="market-quotes-table">
            <thead>
              <tr>
                {headers.map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody aria-busy={loading}>
              {loading ? (
                [1, 2, 3, 4].map((row) => (
                  <tr key={row}>
                    {headers.map((h) => (
                      <td key={h}>
                        <span className="market-placeholder" />
                      </td>
                    ))}
                  </tr>
                ))
              ) : status || !entries?.length ? (
                <tr>
                  <td colSpan={headers.length}>
                    {status ?? "No entries for this maturity."}
                  </td>
                </tr>
              ) : (
                entries.map(({ cells, key }) => (
                  <tr key={key}>
                    {cells.map((cell, i) => (
                      <td key={headers[i]}>{cell}</td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </TabsContent>
    </Tabs>
  );
}
