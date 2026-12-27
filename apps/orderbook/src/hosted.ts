import {
  readChainFile,
  resolveChains,
} from "../../../packages/sdk/src/chain-config.ts";
import { createClient } from "@libsql/client";
import { keccak256, zeroAddress } from "viem";
import {
  address,
  uint,
  POLICY_HASH,
  readDeployment,
  readProduct,
  type Network,
} from "../../../packages/sdk/src/index.ts";
import { readClient } from "../../../packages/sdk/src/read-client.ts";
import type { PositionSource } from "./position-metadata.ts";
import { Book } from "./book.ts";
import { LibsqlStore } from "./libsql-store.ts";

export type HostedChain = {
  network: Network;
  chainId: number;
  blueMarketId?: string;
};
export type HostedOptions = {
  origin: string;
  chains: HostedChain[];
  retired?: Book[];
  positionSources?: Map<number, PositionSource>;
};

function required(env: NodeJS.ProcessEnv, name: string) {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}
function endpoint(env: NodeJS.ProcessEnv, name: string, protocol = "https:") {
  const value = required(env, name);
  const url = URL.parse(value);
  if (
    !url ||
    url.protocol !== protocol ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.hash
  )
    throw new Error(`Invalid ${name}`);
  return value;
}

export function hostedConfig(
  env: NodeJS.ProcessEnv,
  rows: unknown,
  localBase = false,
) {
  const origin = localBase
    ? "http://127.0.0.1:5173"
    : endpoint(env, "WEB_ORIGIN");
  if (new URL(origin).origin !== origin) throw new Error("Invalid WEB_ORIGIN");
  const chains: HostedChain[] = [];
  const profiles = [];
  for (const {
    network,
    chainId,
    rpcUrls,
    archiveRpcUrls,
    product: settings,
    blueMarketIds,
    indexerUrl,
  } of resolveChains(rows, env)) {
    const chain: HostedChain = { network, chainId };
    chains.push(chain);
    // The local wallet app can browse Ethereum without ever creating an Ethereum writer.
    if (localBase && network !== "base") continue;
    if (!localBase && env.BOOK_PUBLIC_ONLY === "1") continue;
    const prefix = network.toUpperCase() + "_";
    const product = env[prefix + "PRODUCT_ADDRESS"]?.trim() || settings.address;
    if (product == null || product === "") continue;
    if (address(product) === zeroAddress)
      throw new Error("Invalid product address");
    const fromBlock = env[prefix + "PRODUCT_FROM_BLOCK"] || settings.fromBlock;

    if (!fromBlock) throw new Error("Missing " + prefix + "PRODUCT_FROM_BLOCK");
    chain.blueMarketId = blueMarketIds[0];
    if (!rpcUrls.length) throw new Error("Missing " + prefix + "READ_RPC_URL");
    const block = uint(fromBlock, 64);
    if (!block) throw new Error("Invalid deployment block");
    profiles.push({
      id: network,
      network,
      chainId,
      product: address(product),
      rpcUrls,
      archiveRpcUrls,
      fromBlock: block,
      blueMarketIds,
      runtimeHash:
        settings.runtimeHash &&
        settings.address &&
        address(settings.address) === address(product)
          ? settings.runtimeHash
          : undefined,
      indexerUrl:
        indexerUrl ??
        (!localBase && env.INDEXER_URL
          ? endpoint(env, "INDEXER_URL")
          : undefined),
    });
  }
  if (localBase && profiles.length !== 1)
    throw new Error("Missing Base deployment");
  const database = profiles.length
    ? {
        url: endpoint(env, "TURSO_DATABASE_URL", "libsql:"),
        authToken: required(env, "TURSO_AUTH_TOKEN"),
      }
    : undefined;
  return { origin, chains, profiles, database };
}

export async function hostedBooks(env = process.env, localBase = false) {
  // Keep the original single-Base environment usable with the new image.
  const legacy =
    env.BOOK_MODE === "base" ||
    (!env.BOOK_CHAINS_FILE &&
      env.PRODUCT_ADDRESS &&
      !env.BASE_PRODUCT_ADDRESS &&
      !env.ETHEREUM_PRODUCT_ADDRESS);
  const rows =
    !localBase && legacy
      ? [
          {
            network: "base",
            chainId: 8453,
            rpcUrls: [{ env: "READ_RPC_URL" }],
            blueMarketIds: [required(env, "BLUE_MARKET_ID")],
            product: {
              address: required(env, "PRODUCT_ADDRESS"),
              fromBlock: env.PRODUCT_FROM_BLOCK,
            },
          },
        ]
      : await readChainFile(env);
  const { origin, chains, profiles, database } = hostedConfig(
    env,
    rows,
    localBase,
  );
  const books = new Map<string, Book>();
  const retired: Book[] = [];
  const positionSources = new Map<number, PositionSource>();
  if (database) {
    const db = createClient(database);
    for (const profile of profiles) {
      const client = readClient(profile);
      const block = await client.getBlock();
      if (block.number < profile.fromBlock)
        throw new Error("Product deployment block is in the future");
      if (profile.runtimeHash) {
        const code = await client.getCode({
          address: profile.product,
          blockNumber: block.number,
        });
        if (!code || keccak256(code) !== profile.runtimeHash)
          throw new Error("Product runtime differs from configured deployment");
      }
      const prefix = `${profile.chainId}/${profile.product.toLowerCase()}/v4/${POLICY_HASH}/`;
      const active = await LibsqlStore.outstandingMarkets(
        db,
        prefix,
        block.timestamp,
      );
      const ids = new Set([...profile.blueMarketIds, ...active]);
      if (!ids.size) {
        const deployment = await readProduct(client, profile);
        positionSources.set(profile.chainId, {
          client,
          product: profile.product,
          indexerUrl: profile.indexerUrl,
          deployment,
          async snapshot() {
            const latest = await client.getBlock();
            return {
              blockNumber: latest.number,
              timestamp: latest.timestamp,
              stale:
                BigInt(Math.floor(Date.now() / 1000)) > latest.timestamp + 120n,
            };
          },
        });
      }
      for (const tradingMarketId of ids) {
        const deployment = await readDeployment(client, {
          ...profile,
          tradingMarketId,
        });
        const store = await LibsqlStore.open(db, prefix + tradingMarketId);
        await store.restoreUnexpired(block.timestamp);
        const book = new Book(
          client,
          deployment,
          store,
          profile.fromBlock,
          120n,
          profile.indexerUrl,
        );
        if (profile.blueMarketIds.includes(tradingMarketId))
          books.set(profile.network + "-" + tradingMarketId, book);
        else retired.push(book);
      }
    }
  }
  return { books, origin, chains, retired, positionSources };
}
