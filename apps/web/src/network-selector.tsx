import { Select } from "@base-ui/react/select";
import { Check, ChevronDown } from "lucide-react";
import { type Deployment, networkName } from "./market";

function NetworkMark({ network }: { network: Deployment["network"] }) {
  return network === "ethereum" ? (
    <img className="network-mark" src="/tokens/ethereum.svg" alt="" />
  ) : (
    <span className="network-mark base" aria-hidden="true" />
  );
}

export function NetworkSelector({
  deployment,
  profiles,
  disabled,
  onChange,
}: {
  deployment: Deployment;
  profiles: Deployment[];
  disabled: boolean;
  onChange: (id: string) => void;
}) {
  const local = deployment.chainId === 31337 || deployment.chainId === 31338;
  return (
    <Select.Root
      value={deployment.id}
      disabled={disabled}
      onValueChange={(value) => {
        if (value) onChange(value);
      }}
    >
      <Select.Trigger className="network-picker" aria-label="Select network">
        <NetworkMark network={deployment.network} />
        <Select.Value className="network-name">
          {local ? "Anvil" : networkName(deployment.network)}
        </Select.Value>
        <Select.Icon>
          <ChevronDown size={13} aria-hidden="true" />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Positioner
          className="network-menu-positioner"
          sideOffset={8}
          align="end"
          alignItemWithTrigger={false}
        >
          <Select.Popup className="network-menu">
            <Select.List>
              <Select.Group>
                {profiles.map((profile) => (
                  <Select.Item
                    className="network-menu-item"
                    key={profile.id}
                    value={profile.id}
                  >
                    <NetworkMark network={profile.network} />
                    <Select.ItemText>
                      {networkName(profile.network)} · {profile.loanSymbol} /{" "}
                      {profile.collateralSymbol}
                      {profile.chainId === 31337 || profile.chainId === 31338
                        ? " · Anvil fork"
                        : ""}
                    </Select.ItemText>
                    <Select.ItemIndicator className="network-menu-check">
                      <Check size={14} />
                    </Select.ItemIndicator>
                  </Select.Item>
                ))}
              </Select.Group>
            </Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}
