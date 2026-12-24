import { useRef } from "react";
import { Select } from "@base-ui/react/select";
import { Check, ChevronDown } from "lucide-react";
import { type Deployment, networkName } from "./market";
import { networkIcons } from "./network-icons";

function NetworkMark({ network }: { network: Deployment["network"] }) {
  return (
    <img
      className={network === "base" ? "network-mark base" : "network-mark"}
      src={networkIcons[network]}
      alt=""
    />
  );
}

export function NetworkSelector({
  deployment,
  profiles,
  disabled,
  onChange,
}: {
  deployment?: Pick<Deployment, "network" | "chainId">;
  profiles: Pick<Deployment, "network" | "chainId" | "id">[];
  disabled: boolean;
  onChange: (id: string) => void;
}) {
  // A route change remounts the header. Leave the popup mounted through its exit.
  const next = useRef<string | null>(null);
  const open = useRef(false);
  const local = deployment?.chainId === 31337 || deployment?.chainId === 31338;
  const chains = Array.from(
    new Map(profiles.map((profile) => [profile.chainId, profile])).values(),
  );
  return (
    <Select.Root
      value={deployment ? String(deployment.chainId) : null}
      disabled={disabled}
      onOpenChange={(visible) => {
        open.current = visible;
        if (visible) next.current = null;
      }}
      onOpenChangeComplete={(visible) => {
        if (visible || !next.current) return;
        const id = next.current;
        next.current = null;
        onChange(id);
        requestAnimationFrame(() =>
          document
            .querySelector<HTMLButtonElement>("button.network-picker")
            ?.focus({ preventScroll: true }),
        );
      }}
      onValueChange={(value) => {
        if (!value || value === String(deployment?.chainId)) return;
        const profile = chains.find((chain) => String(chain.chainId) === value);
        if (!profile) return;
        if (open.current) next.current = profile.id;
        else onChange(profile.id);
      }}
    >
      <Select.Trigger
        className="network-picker"
        aria-label={
          deployment
            ? "Select network, " + networkName(deployment.network)
            : "Select network"
        }
      >
        {deployment && <NetworkMark network={deployment.network} />}
        <Select.Value className="network-name">
          {deployment ? networkName(deployment.network) : "Choose network"}
          {local ? " · Anvil fork" : ""}
        </Select.Value>
        <Select.Icon data-slot="select-trigger-icon">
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
