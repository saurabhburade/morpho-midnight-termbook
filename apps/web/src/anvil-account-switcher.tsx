import { useState } from "react";
import { useAccount } from "wagmi";
import type { Address } from "viem";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { anvilEnabled } from "./wallet-config";
import { switchAnvilAccount } from "./anvil-accounts";
import { short } from "./market";

export function AnvilAccountSwitcher({
  disabled = false,
}: {
  disabled?: boolean;
}) {
  const { address, addresses, connector, chainId } = useAccount();
  const [switching, setSwitching] = useState(false);
  if (
    !anvilEnabled ||
    !address ||
    !connector ||
    connector.id !== "midnight-anvil" ||
    connector.type !== "anvil" ||
    ![31337, 31338].includes(chainId ?? 0) ||
    !addresses?.length
  )
    return null;
  return (
    <Select
      value={address}
      disabled={disabled || switching}
      items={addresses.map((account) => ({
        value: account,
        label: `Test wallet · ${short(account)}`,
      }))}
      onValueChange={async (next) => {
        if (!next || next === address || disabled || switching) return;
        setSwitching(true);
        try {
          await switchAnvilAccount(connector, next as Address, localStorage);
        } catch (error) {
          toast.add({
            title: "Could not switch test account",
            description: error instanceof Error ? error.message : "Try again.",
            type: "error",
          });
        } finally {
          setSwitching(false);
        }
      }}
    >
      <SelectTrigger aria-label="Switch local test account">
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end" alignItemWithTrigger={false}>
        <SelectGroup>
          {addresses.map((account) => (
            <SelectItem key={account} value={account}>
              <span className="font-mono">{account}</span>
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
