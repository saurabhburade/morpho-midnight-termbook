import { useId, useState } from "react";
import { skipToken, useQuery } from "@tanstack/react-query";
import { formatUnits, zeroAddress, type Address, type Hex } from "viem";
import {
  type LendSource,
  availableWalletFunds,
  readBlueFunding,
  walletLimitFunds,
} from "./blue-funding";
import { request, type Deployment } from "./market";

export type { LendSource } from "./blue-funding";

export function useLendSource({
  deployment,
  account,
  blueMarket,
  tenor,
  balance,
  enabled,
  refreshKey,
  newSalt,
  initialSource = "wallet",
  initialSalt,
  scopeKey,
  depositWalletToBlue = false,
}: {
  deployment: Deployment;
  account: Address | null;
  blueMarket: string;
  tenor: number;
  balance?: bigint;
  enabled: boolean;
  refreshKey?: string;
  newSalt?: Hex;
  initialSource?: "wallet" | "blue";
  initialSalt?: Hex;
  scopeKey?: string;
  depositWalletToBlue?: boolean;
}) {
  const key = `${deployment.chainId}/${deployment.id}/${account}/${blueMarket}/${tenor}/${newSalt ?? ""}/${scopeKey ?? ""}`;
  const [choice, setChoice] = useState({
    key,
    source: initialSource,
    salt: initialSalt,
  });
  if (choice.key !== key)
    setChoice({ key, source: initialSource, salt: initialSalt });
  const source = choice.source;
  const chosenSalt = choice.salt;
  const setSource = (source: "wallet" | "blue") =>
    setChoice((value) => ({ ...value, source }));
  const setSalt = (salt: Hex) => setChoice((value) => ({ ...value, salt }));
  const active = enabled && !!account && deployment.tenors.includes(tenor);
  const wallet = useQuery({
    queryKey: ["lend-wallet-reserved", deployment.id, account, refreshKey],
    queryFn: active
      ? ({ signal }) =>
          request<{ reserved: string; balanceReserved?: string }>(
            `/reserved?${new URLSearchParams({ deployment: deployment.id, wallet: account, side: "bid" })}`,
            { signal },
          )
      : skipToken,
    retry: false,
    staleTime: 5000,
    refetchInterval: 15000,
  });
  const blue = useQuery({
    queryKey: [
      "lend-blue-balances",
      deployment.id,
      account,
      blueMarket,
      tenor,
      refreshKey,
      newSalt,
    ],
    queryFn:
      active && blueMarket
        ? async ({ signal }) => {
            const funding = await readBlueFunding(
              deployment.id,
              account,
              blueMarket,
              tenor,
              undefined,
              signal,
            );
            if (newSalt && !funding.positions.some((p) => p.salt === newSalt)) {
              const fresh = await readBlueFunding(
                deployment.id,
                account,
                blueMarket,
                tenor,
                newSalt,
                signal,
              );
              funding.positions.push(
                ...fresh.positions.filter((p) => p.callback !== zeroAddress),
              );
            }
            return funding;
          }
        : skipToken,
    retry: false,
    staleTime: 5000,
    refetchInterval: 15000,
  });
  const positions = blue.data?.positions ?? [];
  const salt =
    chosenSalt ??
    positions.reduce<(typeof positions)[number] | undefined>(
      (best, p) =>
        !best || BigInt(p.availableToQuote) > BigInt(best.availableToQuote)
          ? p
          : best,
      undefined,
    )?.salt ??
    newSalt;
  const position = positions.find((p) => p.salt === salt);
  const walletAvailable =
    balance === undefined || !wallet.data || wallet.isError
      ? undefined
      : availableWalletFunds(
          balance,
          wallet.data.balanceReserved ?? wallet.data.reserved,
        );
  const blueAvailable =
    !blue.data || blue.isError
      ? undefined
      : BigInt(position?.availableToQuote ?? 0);
  const walletQuotable = depositWalletToBlue
    ? walletAvailable === undefined || !blue.data || blue.isError
      ? undefined
      : walletLimitFunds(
          walletAvailable,
          positions.find((p) => p.salt === newSalt),
        )
    : walletAvailable;
  const available = source === "wallet" ? walletQuotable : blueAvailable;
  const error =
    source === "wallet"
      ? wallet.isError || (depositWalletToBlue && blue.isError)
      : blue.isError;
  const maxAvailable =
    walletQuotable === undefined && blueAvailable === undefined
      ? undefined
      : (walletQuotable ?? 0n) > (blueAvailable ?? 0n)
        ? walletQuotable
        : blueAvailable;
  const selection: LendSource | undefined =
    source === "wallet"
      ? { type: "wallet" }
      : position
        ? {
            type: "blue",
            market: position.blueMarketId,
            salt: position.salt,
            callback: position.callback as Address,
          }
        : undefined;
  return {
    source,
    setSource,
    salt,
    setSalt,
    positions,
    position,
    wallet,
    blue,
    balance,
    walletAvailable,
    blueAvailable,
    available,
    maxAvailable,
    anyReady: maxAvailable !== undefined,
    error,
    selection,
    newSalt,
    ready: available !== undefined && !error,
  };
}

export function LendSourcePicker({
  funding,
  deployment,
  busy,
}: {
  funding: ReturnType<typeof useLendSource>;
  deployment: Deployment;
  busy: boolean;
}) {
  const { source } = funding;
  const radioName = useId();
  const value = (amount?: bigint | string) => {
    if (amount === undefined) return "0.00";
    const [whole, fraction = ""] = formatUnits(
      BigInt(amount),
      deployment.loanDecimals,
    ).split(".");
    return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${fraction.padEnd(2, "0")} ${deployment.loanSymbol}`;
  };
  return (
    <div className="space-y-3">
      <fieldset className="space-y-2" disabled={busy}>
        <legend
          data-slot="field-label"
          className="text-sm font-normal text-muted-foreground"
        >
          Lend from
        </legend>
        <div
          className="grid grid-cols-2 gap-2"
          role="radiogroup"
          aria-label="Lend from"
        >
          {(
            [
              {
                type: "wallet",
                label: "Wallet",
                amount: funding.balance,
              },
              {
                type: "blue",
                label: "Blue",
                amount: funding.blueAvailable,
              },
            ] as const
          ).map((option) => (
            <label
              key={option.type}
              className={`min-w-0 cursor-pointer rounded-lg border border-border px-2.5 py-2 ${source === option.type ? "bg-muted/50" : ""}`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-normal">{option.label}</span>
                <input
                  type="radio"
                  className="size-3.5"
                  name={radioName}
                  aria-label={option.label}
                  value={option.type}
                  checked={source === option.type}
                  onChange={() => funding.setSource(option.type)}
                />
              </div>
              <div className="mt-0.5 break-words text-xs font-semibold tabular-nums">
                {value(option.amount)}
              </div>
            </label>
          ))}
        </div>
      </fieldset>
    </div>
  );
}
