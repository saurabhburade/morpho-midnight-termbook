import { afterEach, expect, test, vi } from "vitest";
import { readWalletFunding } from "./wallet-funding";

afterEach(() => vi.unstubAllGlobals());
test("an outdated API or stale snapshot cannot masquerade as zero wallet commitments", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ reserved: "0" }))),
  );
  await expect(readWalletFunding("one", "wallet")).rejects.toThrow(
    "funding unavailable",
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({ snapshot: { stale: true }, reserved: "0" }),
        ),
    ),
  );
  await expect(readWalletFunding("one", "wallet")).rejects.toThrow(
    "funding unavailable",
  );
});
