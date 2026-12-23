import { describe, expect, it } from "vitest";
import {
  hasPositionAmount,
  positionActionAmount,
  positionAmountAtShare,
  positionAmountShare,
  projectedPosition,
} from "./position-action";

describe("position action amounts", () => {
  it("parses loan and collateral amounts without rounding away precision", () => {
    expect(positionActionAmount("2.5", 6, 10_000_000n)).toBe(2_500_000n);
    expect(positionActionAmount("0.000000000000000001", 18)).toBe(1n);
    expect(positionActionAmount("0.0000001", 6)).toBe(0n);
    expect(positionActionAmount("1.0000001", 6)).toBe(0n);
    expect(positionActionAmount("0.00000001", 8)).toBe(1n);
  });

  it.each(["", "0", "-1", "NaN", "Infinity", "1e3", "1,000", "1.", ".5"])(
    "rejects invalid amount %s",
    (value) => {
      expect(positionActionAmount(value, 6)).toBe(0n);
    },
  );

  it("accepts the balance and rejects larger amounts and overflow", () => {
    expect(positionActionAmount("10", 6, 10_000_000n)).toBe(10_000_000n);
    expect(positionActionAmount("10.000001", 6, 10_000_000n)).toBe(0n);
    expect(positionActionAmount("1", 6, 0n)).toBe(0n);
    expect(positionActionAmount((2n ** 128n).toString(), 0)).toBe(0n);
  });

  it("retains full repayment, release and redemption without amount inputs", () => {
    for (const action of ["repay", "withdraw", "redeem"] as const)
      expect(hasPositionAmount(action)).toBe(false);
    for (const action of [
      "repay-partial",
      "add-collateral",
      "remove-collateral",
    ] as const)
      expect(hasPositionAmount(action)).toBe(true);
  });
});

describe("position balance preview", () => {
  const position = { collateral: 1_000_000n, debt: 101_577_014n };

  it("projects collateral changes without changing the outstanding loan", () => {
    expect(projectedPosition(position, "add-collateral", 100_000n)).toEqual({
      collateral: 1_100_000n,
      debt: position.debt,
    });
    expect(projectedPosition(position, "remove-collateral", 100_000n)).toEqual({
      collateral: 900_000n,
      debt: position.debt,
    });
    expect(projectedPosition(position, "withdraw", 0n)).toEqual({
      collateral: 0n,
      debt: position.debt,
    });
  });

  it("preserves collateral for partial and full repayment including the last unit", () => {
    expect(projectedPosition(position, "repay-partial", 50_000_000n)).toEqual({
      collateral: position.collateral,
      debt: 51_577_014n,
    });
    expect(
      projectedPosition(position, "repay-partial", position.debt - 1n).debt,
    ).toBe(1n);
    expect(projectedPosition(position, "repay", position.debt)).toEqual({
      collateral: position.collateral,
      debt: 0n,
    });
    expect(projectedPosition(position, "add-collateral", 0n)).toEqual(position);
    expect(projectedPosition(position, "repay-partial", 0n)).toEqual(position);
  });
});

describe("position percentage controls", () => {
  it("scales exact loan and collateral amounts and reaches the full maximum", () => {
    expect(positionAmountAtShare(10_033_269n, 50)).toBe(5_016_634n);
    expect(positionAmountAtShare(10_033_269n, 100)).toBe(10_033_269n);
    expect(positionAmountAtShare(100_000_000_000_000_000n, 25)).toBe(
      25_000_000_000_000_000n,
    );
    expect(positionAmountAtShare(1n, 50)).toBe(0n);
    expect(positionAmountAtShare(1n, 100)).toBe(1n);
  });
  it("bounds the percentage range and handles unavailable or empty balances", () => {
    expect(positionAmountAtShare(100n, -1)).toBe(0n);
    expect(positionAmountAtShare(100n, 101)).toBe(100n);
    expect(positionAmountAtShare(100n, Number.NaN)).toBe(0n);
    expect(positionAmountShare(0n, 100n)).toBe(0);
    expect(positionAmountShare(1n, 0n)).toBe(0);
    expect(positionAmountShare(1n)).toBe(0);
    expect(positionAmountShare(101n, 100n)).toBe(100);
  });
  it("keeps manually entered amounts reflected in the percentage", () => {
    expect(
      positionAmountShare(25_000_000_000_000_000n, 100_000_000_000_000_000n),
    ).toBe(25);
    expect(positionAmountShare(5_016_634n, 10_033_269n)).toBe(50);
    expect(positionAmountShare(10_033_269n, 10_033_269n)).toBe(100);
  });
});
