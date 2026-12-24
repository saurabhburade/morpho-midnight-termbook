export function indexerHeaders(
  chainId: number,
  url: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  const scoped =
    chainId === 8453
      ? process.env.BASE_INDEXER_API_KEY
      : chainId === 1
        ? process.env.ETHEREUM_INDEXER_API_KEY
        : undefined;
  // Never forward shared credentials to a different chain-specific endpoint.
  const shared = url === process.env.INDEXER_URL;
  const token = scoped || (shared ? process.env.INDEXER_API_KEY : undefined);
  if (token) headers.authorization = `Bearer ${token}`;
  else if (shared && process.env.INDEXER_ADMIN_SECRET)
    headers["x-hasura-admin-secret"] = process.env.INDEXER_ADMIN_SECRET;
  return headers;
}

export const localBaseGraphql = "http://127.0.0.1:8086/v1/graphql";

// Reject stale, fork or incorrectly scoped checkpoints before trusting a local result.
export async function checkLocalBase(
  url: string,
  chainId: number,
  fromBlock: bigint | undefined,
  head: bigint,
) {
  if (url !== localBaseGraphql) return;
  if (chainId !== 8453 || fromBlock === undefined)
    throw Error("Unexpected local index scope");
  const response = await fetch(url, {
    method: "POST",
    headers: indexerHeaders(chainId, url),
    redirect: "error",
    signal: AbortSignal.timeout(2000),
    body: JSON.stringify({
      query: "{ _meta { chainId startBlock progressBlock isReady } }",
    }),
  });
  const body = (await response.json()) as {
    data?: {
      _meta?: {
        chainId: number;
        startBlock: string;
        progressBlock: string;
        isReady: boolean;
      }[];
    };
  };
  const meta = body.data?._meta;
  if (
    !response.ok ||
    meta?.length !== 1 ||
    meta[0].chainId !== chainId ||
    !meta[0].isReady ||
    BigInt(meta[0].startBlock) !== fromBlock ||
    BigInt(meta[0].progressBlock) < head - 60n
  )
    throw Error("Local Base index is not current");
}
