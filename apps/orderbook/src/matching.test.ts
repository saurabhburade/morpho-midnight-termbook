import { expect, test } from "vitest";
import { getAddress, zeroAddress } from "viem";
import {
  WAD,
  settle,
  tickPrice,
  unitsForCap,
} from "../../../packages/sdk/src/index.ts";
import { matchUnits } from "./matching.ts";

const tick = 4336;
const unitPrice = tickPrice(tick);
const bid = {
  maker: getAddress("0x0000000000000000000000000000000000000001"),
  allowedTaker: zeroAddress,
  buy: true,
  tenor: 2592000,
  unitPrice,
  settlementFee: 0n,
  remaining: 100000000n,
  estimatedUnits: unitsForCap(100000000n, unitPrice, false),
  collateralUnits: 0n,
};
const ask = {
  ...bid,
  maker: getAddress("0x0000000000000000000000000000000000000002"),
  buy: false,
  remaining: 25000000n,
  estimatedUnits: unitsForCap(25000000n, unitPrice, true),
  collateralUnits: 26000000n,
};

test("same-tick partial match settles the exact smaller principal without rounding dust", () => {
  const units = matchUnits(bid, ask);
  expect(units).toBe(25204106n);
  expect(settle(true, tick, 0n, units)).toEqual({
    buyerAssets: 25000000n,
    sellerAssets: 25000000n,
  });
  expect(settle(true, tick, 0n, units - 1n).sellerAssets).toBeLessThan(
    ask.remaining,
  );
  expect(
    matchUnits(
      { ...bid, estimatedUnits: unitsForCap(1000000n, unitPrice, false) },
      ask,
    ),
  ).toBe(1008165n);
});

test("match price covers settlement fees and respects collateral capacity", () => {
  expect(matchUnits({ ...bid, settlementFee: 1n }, ask)).toBe(0n);
  const fee = WAD / 1000n;
  const units = matchUnits(
    { ...bid, settlementFee: fee },
    { ...ask, unitPrice: unitPrice - fee, collateralUnits: 10000000n },
  );
  expect(units).toBeGreaterThan(0n);
  expect(units).toBeLessThanOrEqual(10000000n);
  const amounts = settle(true, tick, fee, units);
  expect(amounts.buyerAssets).toBeGreaterThan(amounts.sellerAssets);
  expect(amounts.sellerAssets).toBeLessThanOrEqual(ask.remaining);
});

test("skip self, restricted, unfunded, wrong side, different tenor and non-crossing quotes", () => {
  for (const other of [
    { maker: bid.maker },
    { buy: true },
    { allowedTaker: ask.maker },
    { tenor: 90 * 86400 },
    { collateralUnits: 0n },
    { unitPrice: unitPrice + 1n },
    { remaining: 0n },
  ])
    expect(matchUnits(bid, { ...ask, ...other })).toBe(0n);
  expect(
    matchUnits(
      { ...bid, allowedTaker: ask.maker },
      { ...ask, allowedTaker: bid.maker },
    ),
  ).toBeGreaterThan(0n);
});
