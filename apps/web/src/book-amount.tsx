import { formatUnits } from "viem";
import { Skeleton } from "@/components/ui/skeleton";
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

export function BookLevelsSkeleton() {
  return [1, 2, 3, 4, 5, 6].map((row) => (
    <div
      className="book-level book-level-skeleton"
      key={row}
      aria-hidden="true"
    >
      <Skeleton className="market-placeholder" />
      <Skeleton className="market-placeholder" />
      <Skeleton className="market-placeholder" />
    </div>
  ));
}
