import { useState } from "react";
import { markets } from "./config/markets";
import { configuredToken } from "./market-catalog";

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
  const icon = address
    ? configuredToken(chainId, address)?.iconUrl
    : markets
        .flatMap((m) => [m.loan, m.collateral])
        .find((asset) => asset.symbol === symbol)?.iconUrl;
  return icon && !failed.includes(icon) ? (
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
