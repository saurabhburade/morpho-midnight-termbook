import { ceilDiv } from "./math.ts";
import { DAY, WAD } from "./quote.ts";

const MAX_UINT64 = (1n << 64n) - 1n;
const MAX_UINT128 = (1n << 128n) - 1n;

export function exactAprMaturity(
  principal: bigint,
  aprWad: bigint,
  tenor: number,
) {
  if (
    principal <= 0n ||
    aprWad < 0n ||
    aprWad > MAX_UINT64 ||
    !Number.isInteger(tenor) ||
    tenor <= 0 ||
    tenor > 0xffffffff
  )
    return null;
  const total =
    principal + ceilDiv(principal * aprWad * BigInt(tenor), WAD * 365n * DAY);
  return total <= MAX_UINT128 ? total : null;
}
