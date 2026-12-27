import { useState } from "react";
import { skipToken, useQuery } from "@tanstack/react-query";
import { formatUnits, zeroAddress, type Address, type Hex } from "viem";
import { RadioCards } from "@/components/radio-cards";
import { Skeleton } from "@/components/ui/skeleton";
import {
  type LendSource,
  availableWalletFunds,
  readBlueFunding,
  walletLimitFunds,
} from "./blue-funding";
import { display, request, type Deployment } from "./market";

export type { LendSource } from "./blue-funding";

export function useLendSource({
  deployment,
  account,
  blueMarket,
  tenor,
  balance,
  enabled,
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
    queryKey: [
      "lend-wallet-reserved",
      deployment.chainId,
      deployment.id,
      account,
    ],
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
      deployment.chainId,
      deployment.id,
      account,
      blueMarket,
      tenor,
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
  const value = (amount?: bigint | string) => {
    if (amount === undefined) return "0.00";
    const raw = BigInt(amount);
    const { loanDecimals, loanSymbol } = deployment;
    const label = display(raw, loanDecimals, true);
    return (
      <span title={`${formatUnits(raw, loanDecimals)} ${loanSymbol}`}>
        {label} {loanSymbol}
      </span>
    );
  };
  const blueBalance = funding.blue.isLoading ? (
    <>
      <Skeleton
        className="h-4 w-20 bg-muted-foreground/20"
        aria-hidden="true"
      />
      <span className="sr-only">Checking Blue balance</span>
    </>
  ) : funding.blue.isError ? (
    "Unavailable"
  ) : (
    value(funding.blueAvailable)
  );
  return (
    <RadioCards
      label="Lend from"
      options={[
        { value: "wallet", label: "Wallet", detail: value(funding.balance) },
        { value: "blue", label: "Blue", detail: blueBalance },
      ]}
      value={funding.source}
      disabled={busy}
      onChange={funding.setSource}
    />
  );
}
