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
  const chains = Array.from(
    new Map(profiles.map((profile) => [profile.chainId, profile])).values(),
  );
  return (
    <Select.Root
      value={String(deployment.chainId)}
      disabled={disabled}
      onValueChange={(value) => {
        if (!value || value === String(deployment.chainId)) return;
        const profile = chains.find((chain) => String(chain.chainId) === value);
        if (profile) onChange(profile.id);
      }}
    >
      <Select.Trigger className="network-picker" aria-label="Select network">
        <NetworkMark network={deployment.network} />
        <Select.Value className="network-name">
          {networkName(deployment.network)}
          {local ? " · Anvil fork" : ""}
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
                {chains.map((profile) => (
                  <Select.Item
                    className="network-menu-item"
                    key={profile.chainId}
                    value={String(profile.chainId)}
                  >
                    <NetworkMark network={profile.network} />
                    <Select.ItemText>
                      {networkName(profile.network)}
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
