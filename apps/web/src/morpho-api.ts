const api = "https://api.morpho.org/v0";

export async function readMorpho<T>(
  path: string,
  params: URLSearchParams,
  signal: AbortSignal,
): Promise<T> {
  const url = new URL(`${api}${path}`);
  url.search = params.toString();
  const response = await fetch(url.toString(), { signal });
  if (!response.ok) throw new Error(`Morpho API returned ${response.status}`);
  return (await response.json()) as T;
}

export async function readMorphoPages<T>(
  path: string,
  params: URLSearchParams,
  signal: AbortSignal,
): Promise<T[]> {
  const rows: T[] = [];
  let cursor: string | null = null;
  do {
    const search = new URLSearchParams(params);
    if (cursor) search.set("cursor", cursor);
    const page: { data: T[]; cursor: string | null } = await readMorpho(
      path,
      search,
      signal,
    );
    rows.push(...page.data);
    cursor = page.cursor;
  } while (cursor);
  return rows;
}
