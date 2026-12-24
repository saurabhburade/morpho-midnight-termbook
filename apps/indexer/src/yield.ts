// Envio Cloud builds only apps/indexer. Parity with the SDK is tested offline.
const DAY = 86400n;
const WAD = 10n ** 18n;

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
