import { afterEach, describe, expect, it, vi } from "vitest";
import { DAY, type Deployment } from "./market";
import {
  closestRateMarket,
  readMarketRate,
  readProductRate,
} from "./market-rate";

afterEach(() => vi.unstubAllGlobals());

describe("market rate", () => {
  it("uses the last executed rate in an interval and keeps its real fill time", async () => {
    const end = 1800000000;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          source: "rpc",
          end: String(end),
          fills: [
            {
              buy: true,
              executionTimestamp: String(end - 299),
              maturity: String(end - 299 + 365 * DAY),
              units: "106",
              buyerAssets: "100",
              sellerAssets: "99",
            },
            {
              buy: true,
              executionTimestamp: String(end - 250),
              maturity: String(end - 250 + 365 * DAY),
              units: "102",
              buyerAssets: "100",
              sellerAssets: "99",
            },
          ],
        }),
      ),
    );
    const history = await readProductRate(
      { id: "anvil-ethereum" } as Deployment,
      365 * DAY,
      { interval: 300, window: 600 },
      new AbortController().signal,
    );
    expect(history.bars[0].lend).toBeCloseTo(2, 8);
    expect(history.bars[0].lastFillAt).toEqual({
      lend: end - 250,
      borrow: null,
    });
    expect(history.lendCount).toBe(2);
  });

  it("charts consumed lend bids and borrow asks across rolling maturities using the fork clock", async () => {
    const end = 1800000000;
    const deployment = { id: "anvil-ethereum" } as Deployment;
    const fill = (executionTimestamp: number, tenor: number, buy: boolean) => ({
      buy,
      executionTimestamp: String(executionTimestamp),
      maturity: String(executionTimestamp + tenor),
      units: "106000000",
      buyerAssets: "100000000",
      sellerAssets: "99000000",
    });
    const fetch = vi.fn().mockResolvedValue(
      Response.json({
        source: "rpc",
        end: String(end),
        fills: [fill(end - 300, 365 * DAY, true), fill(end, 365 * DAY, false)],
      }),
    );
    vi.stubGlobal("fetch", fetch);
    const signal = new AbortController().signal;
    const history = await readProductRate(
      deployment,
      365 * DAY,
      { interval: 300, window: 600 },
      signal,
    );
    expect(history).toMatchObject({
      source: "rpc",
      lendCount: 1,
      borrowCount: 1,
      start: end - 600,
      end,
    });
    expect(history.bars).toHaveLength(2);
    expect(history.bars[0].lend).toBeCloseTo(6, 8);
    expect(history.bars[0].borrow).toBeNull();
    expect(history.bars[1].borrow).toBeCloseTo(7.070707, 5);
    expect(history.bars[1].lend).toBeNull();
    expect(fetch.mock.calls[0][0]).toContain(
      "/api/history?deployment=anvil-ethereum",
    );
    expect(fetch.mock.calls[0][1].signal).toBe(signal);
  });

  it("finds the closest unexpired maturity for the requested tenor", () => {
    const now = 100 * DAY;
    const markets = [
      { market_id: "expired", maturity: now },
      { market_id: "near", maturity: now + 15 * DAY },
      { market_id: "far", maturity: now + 50 * DAY },
    ];
    expect(closestRateMarket(markets, 30 * DAY, now)?.market_id).toBe("near");
    expect(closestRateMarket(markets, 90 * DAY, now)?.market_id).toBe("far");
    expect(closestRateMarket(markets.slice(0, 1), DAY, now)).toBeUndefined();
  });

  it("prefers a funded maturity within the selected tenor range", () => {
    const now = 100 * DAY;
    const tenors = [30 * DAY, 90 * DAY, 180 * DAY];
    const markets = [
      { market_id: "short", maturity: now + 59 * DAY, total_units: "100" },
      { market_id: "quiet", maturity: now + 89 * DAY, total_units: "0" },
      { market_id: "funded", maturity: now + 106 * DAY, total_units: "100" },
      { market_id: "long", maturity: now + 185 * DAY, total_units: "0" },
    ];
    expect(closestRateMarket(markets, 90 * DAY, now, tenors)?.market_id).toBe(
      "funded",
    );
    expect(closestRateMarket(markets, 180 * DAY, now, tenors)?.market_id).toBe(
      "long",
    );
  });

  it("averages compounded APYs across all pages and includes zero-rate fills", async () => {
    const now = 100 * DAY;
    const market = { market_id: "market", maturity: now + (365 * DAY) / 2 };
    const trade = (event_type: string, assets: string, units: string) => ({
      event_type,
      created_at: now,
      data: { assets, units },
    });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          data: [trade("lend", "100", "106"), trade("borrow", "0", "100")],
          cursor: "next page",
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          data: [trade("borrow", "200", "200"), trade("roll", "100", "140")],
          cursor: null,
        }),
      );
    vi.stubGlobal("fetch", fetch);
    const signal = new AbortController().signal;

    await expect(
      readMarketRate(market, now, { interval: DAY, window: 30 * DAY }, signal),
    ).resolves.toEqual({
      start: now - 30 * DAY,
      end: now,
      mean: expect.closeTo(6.18, 8),
      lendCount: 1,
      borrowCount: 1,
      bars: [
        {
          timestamp: now,
          lend: expect.closeTo(12.36, 8),
          borrow: 0,
          ohlc: {
            open: expect.closeTo(12.36, 8),
            high: expect.closeTo(12.36, 8),
            low: 0,
            close: 0,
          },
        },
      ],
    });
    const firstPage = new URL(fetch.mock.calls[0][0]);
    const secondPage = new URL(fetch.mock.calls[1][0]);
    expect(firstPage.searchParams.get("created_at_gte")).toBe(
      String(now - 30 * DAY),
    );
    expect(firstPage.searchParams.get("event_types")).toBe("lend,borrow");
    expect(secondPage.searchParams.get("cursor")).toBe("next page");
    expect(fetch.mock.calls[1][1]).toEqual({ signal });
  });

  it.each([30, 90, 180])(
    "uses exactly the selected %i-day window even when there are no fills",
    async (lookbackDays) => {
      const now = 200 * DAY + 100;
      const market = { market_id: "market", maturity: now + 15 * DAY };
      const fetch = vi
        .fn()
        .mockResolvedValue(Response.json({ data: [], cursor: null }));
      vi.stubGlobal("fetch", fetch);

      const history = await readMarketRate(
        market,
        now,
        { interval: DAY, window: lookbackDays * DAY },
        new AbortController().signal,
      );
      expect(history).toMatchObject({
        start: (200 - lookbackDays) * DAY,
        end: 200 * DAY,
        bars: [],
        mean: null,
      });
      expect(fetch).toHaveBeenCalledTimes(1);
      const page = new URL(fetch.mock.calls[0][0]);
      expect(page.pathname).toBe("/v0/midnight/markets/market/transactions");
      expect(page.searchParams.get("created_at_gte")).toBe(
        String(now - lookbackDays * DAY),
      );
      expect(page.searchParams.get("created_at_lte")).toBe(String(now));
    },
  );

  it("uses chronological fills for OHLC within each intraday interval", async () => {
    const interval = 300;
    const now = 100 * DAY + 360;
    const start = 100 * DAY;
    const sample = (
      created_at: number,
      units: string,
      event_type = "lend",
    ) => ({
      created_at,
      event_type,
      data: { assets: "100", units },
    });
    const fetch = vi.fn().mockResolvedValue(
      Response.json({
        data: [
          sample(start + 1, "101"),
          sample(start + 2, "105", "borrow"),
          sample(start + 3, "100"),
          sample(start + interval + 10, "102"),
        ],
        cursor: null,
      }),
    );
    vi.stubGlobal("fetch", fetch);
    const history = await readMarketRate(
      { market_id: "market", maturity: start + 365 * DAY },
      now,
      { interval, window: 600 },
      new AbortController().signal,
    );

    const [first, second] = history.bars;
    expect(first.timestamp).toBe(start);
    expect(first.ohlc).toEqual({
      open: expect.closeTo(1, 5),
      high: expect.closeTo(5, 5),
      low: 0,
      close: 0,
    });
    expect(second.timestamp).toBe(start + interval);
    expect(second.ohlc.close).toBeCloseTo(2, 3);
    expect(
      new URL(fetch.mock.calls[0][0]).searchParams.get("sort_direction"),
    ).toBe("asc");
  });
});
