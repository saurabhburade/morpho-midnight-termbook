import { expect, test } from "vitest";
import { exactAprMaturity } from "./exact-apr.ts";
import { DAY } from "./quote.ts";

test("8% for 30 days derives the rounded payout from the signed terms", () => {
  const principal = 100_000_000n;
  const total = exactAprMaturity(
    principal,
    80_000_000_000_000_000n,
    30 * Number(DAY),
  );
  expect(total).toBe(100_657_535n);
});
