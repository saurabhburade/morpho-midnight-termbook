import { afterEach, expect, test, vi } from "vitest";
import { positionAssets, readPositionPrices } from "./portfolio-prices";
import type { Deployment } from "./market";
afterEach(() => vi.unstubAllGlobals());
test("only position assets are deduplicated and fork addresses use the canonical source chain", () => {
  const profile = {
    canonicalChainId: 1,
    loanToken: "0x01",
    loanDecimals: 6,
    wrappedCollateral: "0x02",
    collateralDecimals: 8,
  } as unknown as Deployment;
  expect(
    positionAssets([{ profile }, { profile }]).map((a) => a.selector),
  ).toEqual(["1:0x01", "1:0x02"]);
});
test("USD requests are bounded, cached by chain/address, and stale or absent prices remain unavailable", async () => {
  let active = 0;
  let peak = 0;
  const now = 1800000000000;
  const fetcher = vi.fn(async (url: string) => {
    active++;
    peak = Math.max(peak, active);
    await Promise.resolve();
    const address = url.split("1:")[1].split("/")[0];
    const response = url.endsWith("/price")
      ? {
          data: {
            chain_id: 1,
            address,
            price: address === "0x09" ? null : 2,
            timestamp: String(now / 1000 - (address === "0x08" ? 99999 : 0)),
          },
        }
      : { data: { decimals: 8 } };
    active--;
    return new Response(JSON.stringify(response));
  });
  vi.stubGlobal("fetch", fetcher);
  const assets = Array.from({ length: 10 }, (_, i) => ({
    selector: `1:0x${String(i).padStart(2, "0")}`,
    address: `0x${String(i).padStart(2, "0")}`,
    decimals: 8,
  }));
  const result = await readPositionPrices(
    assets,
    new AbortController().signal,
    now,
  );
  expect(peak).toBeLessThanOrEqual(4);
  expect(result.size).toBe(8);
  expect(result.has("0x08")).toBe(false);
  expect(result.has("0x09")).toBe(false);
  const calls = fetcher.mock.calls.length;
  await readPositionPrices(assets, new AbortController().signal, now + 1);
  expect(fetcher).toHaveBeenCalledTimes(calls);
});
