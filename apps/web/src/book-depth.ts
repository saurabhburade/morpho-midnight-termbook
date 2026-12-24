export function rateLabel(rate: number | null) {
  return rate === null || !Number.isFinite(rate)
    ? "0.00%"
    : `${rate.toFixed(2)}%`;
}

export function groupDepth<T extends { apr: number | null; size: bigint }>(
  entries: T[],
) {
  const groups = new Map<
    string,
    { label: string; size: bigint; entries: [T, ...T[]] }
  >();
  for (const entry of entries) {
    const label = rateLabel(entry.apr);
    const group = groups.get(label);
    if (group) {
      group.size += entry.size;
      group.entries.push(entry);
    } else {
      groups.set(label, { label, size: entry.size, entries: [entry] });
    }
  }

  let total = 0n;
  return Array.from(groups.values(), (group) => {
    total += group.size;
    return { ...group, total };
  });
}
