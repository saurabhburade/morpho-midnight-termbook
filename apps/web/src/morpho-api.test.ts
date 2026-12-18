import { afterEach, expect, it, vi } from "vitest";
import { readTokenLogo } from "./morpho-api";

afterEach(() => vi.unstubAllGlobals());

it("looks up the logo by chain and normalized token address", async () => {
  const logo = "https://cdn.morpho.org/assets/logos/cbbtc.svg";
  const fetch = vi
    .fn()
    .mockResolvedValue(Response.json({ data: { logo_uri: logo } }));
  vi.stubGlobal("fetch", fetch);
  const { signal } = new AbortController();
  expect(await readTokenLogo(8453, "0xAbCd", signal)).toBe(logo);
  expect(fetch).toHaveBeenCalledWith(
    "https://api.morpho.org/v0/tokens/8453:0xabcd",
    { signal },
  );
});

it.each([null, undefined, "http://example.org/token.svg"])(
  "falls back for an unusable logo %s",
  async (logo_uri) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ data: { logo_uri } })),
    );
    expect(
      await readTokenLogo(1, "0xabc", new AbortController().signal),
    ).toBeNull();
  },
);
