import { formatUnits } from "viem";
import { bookValue } from "./market";

export function BookAmount({
  value,
  decimals,
  description,
  fixed = false,
}: {
  value: bigint;
  decimals?: number;
  description?: string;
  fixed?: boolean;
}) {
  if (decimals === undefined) return <span>0.00</span>;
  const exact = formatUnits(value, decimals);
  return (
    <span title={description ? `${description} · ${exact}` : exact}>
      {bookValue(value, decimals, fixed)}
    </span>
  );
}
