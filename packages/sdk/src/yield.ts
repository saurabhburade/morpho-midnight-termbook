import { DAY, WAD } from "./quote.ts";

// Display APY from the actual principal exchanged and debt units due at
// maturity. Keep token arithmetic in bigint until the dimensionless ratio.
export function executionApy(units: bigint, assets: bigint, tenor: number) {
  if (units <= 0n || assets <= 0n || !Number.isFinite(tenor) || tenor <= 0)
    return null;
  const termReturn = Number(((units - assets) * WAD) / assets) / Number(WAD);
  const apy =
    Math.expm1(Math.log1p(termReturn) * ((365 * Number(DAY)) / tenor)) * 100;
  return Number.isFinite(apy) ? apy : null;
}

// Simple annualized return on the principal exchanged; no reinvestment.
export function executionApr(units: bigint, assets: bigint, tenor: number) {
  if (units <= 0n || assets <= 0n || !Number.isFinite(tenor) || tenor <= 0)
    return null;
  const termReturn = Number(((units - assets) * WAD) / assets) / Number(WAD);
  const apr = termReturn * ((365 * Number(DAY)) / tenor) * 100;
  return Number.isFinite(apr) ? apr : null;
}
