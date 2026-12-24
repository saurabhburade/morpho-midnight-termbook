import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { markets } from "./config/markets";
import { Token } from "./token";

afterEach(() => vi.unstubAllGlobals());

it("renders configured CDN URLs without fetching token metadata or falling back to local assets", () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  for (const m of markets)
    for (const asset of [m.loan, m.collateral]) {
      const markup = renderToStaticMarkup(
        createElement(Token, {
          symbol: asset.symbol,
          address: asset.address,
          chainId: m.chainId,
        }),
      );
      expect(markup).toContain('src="' + asset.iconUrl + '"');
      expect(markup).not.toContain("/tokens/");
    }
  const unknown = renderToStaticMarkup(
    createElement(Token, { symbol: "USDC", address: "0xdead", chainId: 8453 }),
  );
  expect(unknown).not.toContain("<img");
  expect(fetch).not.toHaveBeenCalled();
});
