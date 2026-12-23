import { afterEach, expect, test, vi } from "vitest";
import { zeroAddress, type Hex } from "viem";
import { fillTermsChanged, validateFill, type FillReview } from "./fill-review";
import type { Deployment, QuoteRow } from "./market";

const digest = `0x${"01".repeat(32)}` as Hex;
const row = { id: digest, buy: false, tick: 4300, tenor: 2592000 } as QuoteRow;
const input = { row, units: 1000n, assets: 990n, collateral: 0n };
const deployment = { id: "test" } as Deployment;
const result: FillReview = {
  snapshot: { blockNumber: "100", timestamp: "1000", stale: false },
  checked: [row],
  match: { row, units: "1000", assets: "991" },
};
afterEach(() => vi.unstubAllGlobals());

function respond(payload: FillReview) {
  const fetch = vi
    .fn()
    .mockResolvedValue(new Response(JSON.stringify(payload), { status: 200 }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

test("review requests current validation with the reviewed amounts and converts settlement amounts exactly", async () => {
  const fetch = respond(result);
  const fresh = await validateFill(deployment, zeroAddress, input);
  expect(fresh.input).toEqual({ ...input, assets: 991n });
  const url = new URL(fetch.mock.calls[0][0], "http://localhost");
  expect(url.pathname).toBe("/api/fill-review");
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    deployment: "test",
    id: digest,
    taker: zeroAddress,
    units: "1000",
    assets: "990",
  });
});

test("replacement quotes and settlement changes require a new confirmation", () => {
  expect(fillTermsChanged(input, { ...input })).toBe(false);
  expect(fillTermsChanged(input, { ...input, assets: 991n })).toBe(true);
  expect(fillTermsChanged(input, { ...input, units: 1001n })).toBe(true);
  expect(
    fillTermsChanged(input, {
      ...input,
      row: { ...row, id: `0x${"02".repeat(32)}` },
    }),
  ).toBe(true);
});

test("no candidate and stale or unavailable validation never yield an executable fill", async () => {
  respond({ ...result, match: null });
  expect((await validateFill(deployment, zeroAddress, input)).input).toBeNull();
  respond({ ...result, snapshot: { ...result.snapshot, stale: true } });
  await expect(validateFill(deployment, zeroAddress, input)).rejects.toThrow(
    "Refresh the Loan Book",
  );
  vi.stubGlobal(
    "fetch",
    vi.fn().mockRejectedValue(new Error("RPC unavailable")),
  );
  await expect(validateFill(deployment, zeroAddress, input)).rejects.toThrow(
    "RPC unavailable",
  );
});

test("market review carries the exact ticket funding choice through quote replacement and revalidation", async () => {
  const source = {
    type: "blue" as const,
    market: `0x${"ab".repeat(32)}` as Hex,
    salt: `0x${"cd".repeat(32)}` as Hex,
    callback: zeroAddress,
  };
  const replacement = { ...row, id: `0x${"02".repeat(32)}` as Hex };
  respond({
    ...result,
    match: { units: "1000", assets: "991", row: replacement },
  });
  const fresh = await validateFill(deployment, zeroAddress, {
    ...input,
    source,
  });
  expect(fresh.input?.source).toEqual(source);
  expect(fresh.input?.row.id).toBe(replacement.id);
  respond(result);
  expect(
    (
      await validateFill(deployment, zeroAddress, {
        ...input,
        source: { type: "wallet" },
      })
    ).input?.source,
  ).toEqual({ type: "wallet" });
  expect(
    fillTermsChanged(
      { ...input, source },
      { ...input, source: { type: "wallet" } },
    ),
  ).toBe(true);
  expect(
    fillTermsChanged(
      { ...input, source },
      { ...input, source: { ...source, salt: digest } },
    ),
  ).toBe(true);
});
