import { useState } from "react";
import { Info } from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useQuery } from "@tanstack/react-query";
import { usePublicClient } from "wagmi";
import { executionApr } from "../../../packages/sdk/src/yield.ts";
import { BLUE_RATE_CACHE_MS, readBlueSupplyRate } from "./blue-supply-rate";
import type { Deployment } from "./market";

export function LendRateRow({
  deployment,
  marketId,
  payment,
  total,
  tenor,
  indicative = false,
  displayApr,
}: {
  deployment: Deployment;
  marketId?: string;
  payment: bigint;
  total: bigint;
  tenor: number;
  indicative?: boolean;
  displayApr?: string;
}) {
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const client = usePublicClient({ chainId: deployment.chainId });
  const rate = useQuery({
    queryKey: [
      "blue-supply-apr",
      deployment.chainId,
      deployment.canonicalChainId,
      marketId,
      deployment.loanToken,
      deployment.wrappedCollateral,
    ],
    enabled: !!marketId,
    queryFn: ({ signal }) => {
      if (!marketId) throw new Error("Select a Blue market to compare rates.");
      return readBlueSupplyRate(deployment, marketId, signal, client);
    },
    staleTime: BLUE_RATE_CACHE_MS,
    refetchInterval: BLUE_RATE_CACHE_MS,
    retry: false,
  });
  const fixed = executionApr(total, payment, tenor);
  const benchmark =
    !rate.isError &&
    rate.data &&
    Date.now() - rate.data.observedAt <= BLUE_RATE_CACHE_MS * 2
      ? rate.data
      : null;
  const spread = fixed === null || !benchmark ? null : fixed - benchmark.apr;
  const explanation = [
    displayApr && fixed !== null ? `Net APR: ${fixed.toFixed(2)}%.` : "",
    benchmark
      ? `Morpho Blue: ${benchmark.apr.toFixed(2)}% variable APR, excluding rewards.`
      : "Morpho Blue rate unavailable.",
    displayApr && spread !== null
      ? `${spread >= 0 ? "+" : ""}${spread.toFixed(2)} pp spread.`
      : "",
    indicative
      ? "Estimated after fees; final rate may change."
      : "After fees. No compounding.",
  ]
    .filter(Boolean)
    .join(" ");
  const comparison = (
    <Tooltip open={tooltipOpen} onOpenChange={setTooltipOpen}>
      <TooltipTrigger
        closeOnClick={false}
        onClick={() => setTooltipOpen(true)}
        render={
          <button
            type="button"
            className="lend-rate-value"
            aria-label="Fixed APR and benchmark details"
          />
        }
      >
        <span>
          {displayApr ?? (fixed === null ? "0.00%" : `${fixed.toFixed(2)}%`)}
        </span>
        {displayApr ? (
          <Info size={14} aria-hidden="true" />
        ) : (
          spread !== null && (
            <small>
              ({spread >= 0 ? "+" : ""}
              {spread.toFixed(2)} pp spread)
            </small>
          )
        )}
      </TooltipTrigger>
      <TooltipContent>{explanation}</TooltipContent>
    </Tooltip>
  );
  return (
    <TooltipProvider>
      {displayApr ? (
        comparison
      ) : (
        <div className="lend-rate-row">
          <dt>Fixed APR</dt>
          <dd>{comparison}</dd>
        </div>
      )}
    </TooltipProvider>
  );
}
