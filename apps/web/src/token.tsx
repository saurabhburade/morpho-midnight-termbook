import { skipToken, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { readTokenLogo } from "./morpho-api";

export function Token({
  symbol = "USDC",
  size = "md",
  chainId,
  address,
}: {
  symbol?: string;
  chainId?: number;
  address?: string;
  size?: "sm" | "md" | "lg";
}) {
  const [failed, setFailed] = useState<string[]>([]);
  const logo = useQuery({
    queryKey: ["morpho-token-logo", chainId, address?.toLowerCase()],
    queryFn:
      chainId && address
        ? ({ signal }) => readTokenLogo(chainId, address, signal)
        : skipToken,
    staleTime: 24 * 60 * 60_000,
    gcTime: 60 * 60_000,
    retry: false,
  });
  const localIcon =
    symbol === "USDC"
      ? "/tokens/usdc.png"
      : symbol === "WETH"
        ? "/tokens/weth.svg"
        : undefined;
  const icon = [logo.data, localIcon].find(
    (url) => url && !failed.includes(url),
  );
  return icon ? (
    <img
      alt=""
      src={icon}
      referrerPolicy="no-referrer"
      onError={() => setFailed((previous) => [...previous, icon])}
      className={`token-icon token-${size}`}
    />
  ) : (
    <span aria-hidden="true" className={`token-icon token-${size}`}>
      {symbol.slice(0, 2)}
    </span>
  );
}
