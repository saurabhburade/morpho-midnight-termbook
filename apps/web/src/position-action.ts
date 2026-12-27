import { amount } from "./market";

export type PositionAction =
  | "repay"
  | "repay-partial"
  | "redeem"
  | "withdraw"
  | "add-collateral"
  | "remove-collateral";

export function hasPositionAmount(action: PositionAction) {
  return (
    action === "repay-partial" ||
    action === "add-collateral" ||
    action === "remove-collateral"
  );
}

export function projectedPosition(
  position: { collateral: bigint; debt: bigint },
  action: PositionAction,
  assets: bigint,
) {
  return {
    collateral:
      action === "withdraw" ||
      (action === "repay" && assets > 0n && assets === position.debt)
        ? 0n
        : action === "add-collateral"
          ? position.collateral + assets
          : action === "remove-collateral"
            ? position.collateral - assets
            : position.collateral,
    debt:
      action === "repay" || action === "repay-partial"
        ? position.debt - assets
        : position.debt,
  };
}

export function positionActionAmount(
  value: string,
  decimals: number,
  maximum?: bigint,
) {
  if (!/^\d+(\.\d+)?$/.test(value)) return 0n;
  const assets = amount(value, decimals);
  return assets > 0n &&
    assets < 2n ** 128n &&
    (maximum === undefined || assets <= maximum)
    ? assets
    : 0n;
}

export function positionAmountAtShare(maximum: bigint, percent: number) {
  if (maximum <= 0n || !Number.isFinite(percent)) return 0n;
  const share = BigInt(Math.max(0, Math.min(100, Math.trunc(percent))));
  return (maximum * share) / 100n;
}

export function positionAmountShare(assets: bigint, maximum?: bigint) {
  if (assets <= 0n || !maximum || maximum <= 0n) return 0;
  if (assets >= maximum) return 100;
  return Math.min(99, Number((assets * 100n + maximum / 2n) / maximum));
}
