// Server entry point only. Never bundle the resolved endpoints into the web app.
import { fixedHex } from "./quote.ts";
import { zeroHash } from "viem";
import { readFile } from "node:fs/promises";
import { networks, verifyUpstream, type Network } from "./chain.ts";

export async function readChainFile(env = process.env) {
  try {
    return JSON.parse(
      await readFile(
        env.BOOK_CHAINS_FILE || new URL("../chains.json", import.meta.url),
        "utf8",
      ),
    ) as unknown;
  } catch {
    throw new Error(
      "Cannot read chain configuration. Check the file path and JSON syntax.",
    );
  }
}
export function resolveChains(
  rows: unknown,
  env = process.env,
  localFork = false,
) {
  if (!Array.isArray(rows) || !rows.length)
    throw new Error("Expected hosted chains");
  const seen = new Set<number>();
  function endpoint(entry: unknown, archive = false) {
    let value: string | undefined;
    if (typeof entry === "string") value = entry;
    else if (
      entry &&
      typeof entry === "object" &&
      "env" in entry &&
      typeof entry.env === "string" &&
      /^[A-Z][A-Z0-9_]*$/.test(entry.env)
    )
      value = env[entry.env]?.trim();
    else throw new Error("Invalid endpoint reference");
    if (!value) return undefined;
    const url = URL.parse(value);
    if (
      !url ||
      (url.protocol !== "https:" &&
        !(
          localFork &&
          archive &&
          url.protocol === "http:" &&
          ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
        )) ||
      url.username ||
      url.password ||
      url.hash
    )
      throw new Error("Expected HTTPS endpoint");
    return value;
  }
  function list(entries: unknown, archive = false) {
    if (entries === undefined) return [];
    if (!Array.isArray(entries)) throw new Error("Expected ordered RPC list");
    return [
      ...new Set(
        entries
          .map((entry) => endpoint(entry, archive))
          .filter((v): v is string => !!v),
      ),
    ];
  }
  return rows.map((row) => {
    const network: Network = row?.network;
    if (network !== "base" && network !== "ethereum")
      throw new Error("Unsupported hosted network");
    const chainId = networks[network].chainId;
    if (row.chainId !== chainId || seen.has(chainId))
      throw new Error("Invalid or duplicate chain");
    seen.add(chainId);
    const product: Record<string, unknown> = row.product ?? {};
    if (typeof product !== "object" || Array.isArray(product))
      throw new Error("Expected product settings");
    return {
      network,
      chainId,
      product,
      blueMarketIds: parseBlueMarketIds(row.blueMarketIds ?? []),
      rpcUrls: list(row.rpcUrls),
      archiveRpcUrls: list(row.archiveRpcUrls, true),
      indexerUrl: row.indexerUrl == null ? undefined : endpoint(row.indexerUrl),
    };
  });
}

// Publication and display policy only. Onchain settlement is permissionless.
export function parseBlueMarketIds(entries: unknown) {
  if (!Array.isArray(entries)) throw new Error("Expected blueMarketIds array");
  const seen = new Set<string>();
  return entries.map((value) => {
    const id = fixedHex(value, 32);
    if (id === zeroHash || seen.has(id))
      throw new Error("Invalid or duplicate Blue market ID");
    seen.add(id);
    return id;
  });
}

export async function forkUpstream(
  network: Network,
  env = process.env,
  probe = verifyUpstream,
) {
  const chain = resolveChains(await readChainFile(env), env, true).find(
    (c) => c.network === network,
  );
  const legacy = env[network.toUpperCase() + "_ARCHIVE_RPC_URL"];
  const candidates = chain?.archiveRpcUrls.length
    ? chain.archiveRpcUrls
    : legacy
      ? [legacy]
      : [];
  for (const url of candidates) {
    try {
      return { url, verified: await probe(url, network) };
    } catch {
      // Upstream errors can include the authenticated URL.
    }
  }
  throw new Error(
    `No archive RPC passed the pinned ${network} checks. Check packages/sdk/chains.json or ${network.toUpperCase()}_ARCHIVE_RPC_URL.`,
  );
}
