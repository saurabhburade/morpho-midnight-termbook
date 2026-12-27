import { afterEach, expect, test, vi } from "vitest";
import type { Book } from "./book.ts";
import { livePositions } from "./live-positions.ts";
import { zeroAddress, zeroHash } from "viem";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
const book = {
  deployment: { chainId: 8453, core: zeroAddress },
  product: zeroAddress,
} as unknown as Book;
test("wallet discovery pages all Base markets including collateral-only balances", async () => {
  const row = {
    chain_id: 8453,
    user_address: zeroAddress,
    market_id: zeroHash,
    maturity: 30,
    created_at: 10,
    effective_apr: 0.052603,
    cost_basis: "25000000000000000001",
    loan_token: zeroAddress,
    credit: "32",
    debt: "0",
    collaterals: [{ token: zeroAddress, amount: "10000000000000000001" }],
  };
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ data: [row], cursor: "next +" }))
    .mockResolvedValueOnce(
      Response.json({
        data: [
          {
            ...row,
            credit: "0",
            effective_apr: null,
            cost_basis: null,
            created_at: 20,
            market_id: `0x${"11".repeat(32)}`,
          },
        ],
        cursor: null,
      }),
    );
  vi.stubGlobal("fetch", fetch);
  const result = await livePositions(8453, zeroAddress, book);
  expect(result.positions.map((p) => p.openedAt)).toEqual([20, 10]);
  expect(result.positions[0].fixedApr).toBeNull();
  expect(result.positions[0].principal).toBeNull();
  expect(result.positions[1].fixedApr).toBeCloseTo(5.2603);
  expect(result.positions[1].principal).toBe(25n);
  expect(result.positions[1].collateral[0].assets).toBe(10000000000000000001n);
  expect(
    Object.fromEntries(new URL(fetch.mock.calls[1][0]).searchParams),
  ).toEqual({
    chain_ids: "8453",
    active_only: "false",
    limit: "100",
    cursor: "next +",
    sort_by: "created_at",
    sort_direction: "desc",
  });
});
test("REST failure scopes fallback to indexed product markets with live credit", async () => {
  vi.stubEnv("INDEXER_URL", "https://indexer.example/graphql");
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(
      Response.json({
        data: {
          WalletMarket: [
            {
              marketId: zeroHash,
              firstFillTimestamp: "10",
              maturity: "31536010",
              fillCount: "1",
              lentUnits: "32",
              lentAssets: "25",
              borrowedUnits: "0",
              borrowedAssets: "0",
            },
          ],
        },
      }),
    );
  vi.stubGlobal("fetch", fetch);
  const client = {
    readContract: async ({ functionName }: { functionName: string }) =>
      ({
        toMarket: {
          loanToken: zeroAddress,
          maturity: 31536010n,
          collateralParams: [],
        },
        position: [0n, 0n, 0n, 0n, 0n],
        updatePositionView: [32n, 0n],
        isHealthy: true,
        withdrawable: 0n,
      })[functionName],
  };
  const result = await livePositions(8453, zeroAddress, {
    ...book,
    client,
    snapshot: async () => ({ blockNumber: 99n, stale: false }),
  } as unknown as Book);
  expect(result).toMatchObject({
    scope: "product",
    source: "envio",
    positions: [{ credit: 32n, principal: 25n, openedAt: 10 }],
  });
  expect(result.positions[0].fixedApr).toBeCloseTo(28);
  expect(JSON.parse(fetch.mock.calls[1][1].body).variables).toMatchObject({
    chain: 8453,
    product: zeroAddress,
    wallet: zeroAddress,
    block: "99",
  });
});

test("public Ethereum positions need no product and reject a cross-chain response", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ data: [], cursor: null }))
    .mockResolvedValueOnce(
      Response.json({ data: [{ chain_id: 8453 }], cursor: null }),
    );
  vi.stubGlobal("fetch", fetch);
  expect(await livePositions(1, zeroAddress)).toMatchObject({
    chainId: 1,
    source: "morpho",
    positions: [],
  });
  expect(new URL(fetch.mock.calls[0][0]).searchParams.get("chain_ids")).toBe(
    "1",
  );
  await expect(livePositions(1, zeroAddress)).rejects.toThrow("unavailable");
  await expect(livePositions(1, zeroAddress, book)).rejects.toThrow("chain");
});
