import { useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { readMorpho } from "./morpho-api";
import { ListFilter, Search } from "lucide-react";
import { InputGroupAddon } from "@/components/ui/input-group";
import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from "@/components/ui/combobox";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Token } from "./token";
import type { AssetOption } from "./portfolio";

export function AssetFilter({
  label,
  options,
  selected,
  onChange,
}: {
  label: string;
  options: AssetOption[];
  selected: string[];
  onChange: (values: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const metadata = useQueries({
    queries: options.map((asset) => ({
      queryKey: [
        "portfolio-asset-metadata",
        asset.sourceChainId,
        asset.address,
      ],
      enabled: open,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        readMorpho<{ data: { name?: string } }>(
          `/tokens/${asset.sourceChainId}:${asset.address}`,
          new URLSearchParams(),
          signal,
        ),
      staleTime: 24 * 60 * 60_000,
      retry: false,
    })),
  });
  const items = options.map((asset, index) => ({
    ...asset,
    name: metadata[index]?.data?.data.name,
  }));
  const values = items.filter((option) => selected.includes(option.key));
  const selection =
    values.length === 1
      ? values[0].symbol
      : values.length
        ? String(values.length)
        : null;
  return (
    <Combobox
      multiple
      items={items}
      open={open}
      onOpenChange={setOpen}
      value={values}
      onValueChange={(next) => onChange(next.map((asset) => asset.key))}
      itemToStringLabel={(asset) => `${asset.name ?? ""} ${asset.symbol}`}
      isItemEqualToValue={(a, b) => a.key === b.key}
    >
      <ComboboxTrigger
        render={<Button variant="outline" size="sm" />}
        aria-label={`${label}${selection ? `: ${selection}` : ": All assets"}`}
      >
        <ListFilter data-icon="inline-start" />
        {label}
        {selection && <span>· {selection}</span>}
      </ComboboxTrigger>
      <ComboboxContent
        className="w-80 portfolio-asset-filter-popup"
        aria-label={`${label} filter`}
      >
        <ComboboxInput
          showTrigger={false}
          placeholder="Search assets"
          aria-label={`Search ${label.toLowerCase()}`}
        >
          <InputGroupAddon align="inline-start">
            <Search aria-hidden="true" />
          </InputGroupAddon>
        </ComboboxInput>
        <ComboboxEmpty>No matching assets.</ComboboxEmpty>
        <ComboboxList aria-label={label}>
          <ComboboxGroup>
            <ComboboxCollection>
              {(asset: AssetOption & { name?: string }) => (
                <ComboboxItem key={asset.key} value={asset}>
                  <Token
                    symbol={asset.symbol}
                    chainId={asset.sourceChainId}
                    address={asset.address}
                    size="sm"
                  />
                  <span className="flex flex-col">
                    <span>{asset.name || asset.symbol}</span>
                    <span className="text-label text-muted-foreground">
                      {asset.symbol} · {asset.network}
                    </span>
                  </span>
                </ComboboxItem>
              )}
            </ComboboxCollection>
          </ComboboxGroup>
        </ComboboxList>
        <Separator />
        <div className="flex shrink-0 items-center justify-between gap-2 p-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onChange(options.map((asset) => asset.key))}
            disabled={!options.length}
          >
            Select all
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onChange([])}
            disabled={!values.length}
          >
            Clear all
          </Button>
        </div>
      </ComboboxContent>
    </Combobox>
  );
}
