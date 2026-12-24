import {
  readChainFile,
  resolveChains,
} from "../packages/sdk/src/chain-config.ts";
import { readFile } from "node:fs/promises";
import {
  type DeploymentSelection,
  type Network,
  address,
  networks,
  uint,
} from "../packages/sdk/src/index.ts";

export type Profile = DeploymentSelection & {
  id: string;
  readRpc: string;
  writeRpc?: string;
  fromBlock: bigint;
};

function rpc(envName: unknown, env: NodeJS.ProcessEnv) {
  if (
    typeof envName !== "string" ||
    !/^[A-Z][A-Z0-9_]*$/.test(envName) ||
    !env[envName]
  ) {
    throw new Error(`Missing RPC environment variable ${String(envName)}`);
  }
  return env[envName];
}

export function parseProfiles(value: unknown, env = process.env): Profile[] {
  if (!Array.isArray(value) || value.length === 0)
    throw new Error("Expected a nonempty deployment profile array");
  const ids = new Set<string>();
  const domains = new Set<string>();
  return value.map((entry: unknown) => {
    if (!entry || typeof entry !== "object")
      throw new Error("Expected a deployment profile object");
    const row = entry as Record<string, unknown>;
    if (
      typeof row.id !== "string" ||
      !/^[a-z0-9][a-z0-9-]*$/.test(row.id) ||
      ids.has(row.id)
    ) {
      throw new Error("Expected a unique deployment profile identifier");
    }
    if (
      typeof row.network !== "string" ||
      !Object.hasOwn(networks, row.network)
    ) {
      throw new Error(`Unsupported Midnight network ${String(row.network)}`);
    }
    if (
      row.writeRpcEnv !== undefined &&
      (typeof row.writeRpcEnv !== "string" ||
        !/^[A-Z][A-Z0-9_]*$/.test(row.writeRpcEnv))
    ) {
      throw new Error("Expected writeRpcEnv to name an environment variable");
    }
    const network = row.network as Network;
    const chainId = Number(uint(row.chainId ?? networks[network].chainId, 53));
    if (chainId === 0) throw new Error("Expected a positive signing chain ID");
    const product = address(row.product);
    const domain = `${chainId}-${product.toLowerCase()}`;
    if (domains.has(domain))
      throw new Error("Duplicate signing chain and product address");
    ids.add(row.id);
    domains.add(domain);
    return {
      id: row.id,
      network,
      chainId,
      product,

      readRpc: rpc(row.readRpcEnv, env),
      writeRpc:
        row.writeRpcEnv === undefined
          ? undefined
          : env[String(row.writeRpcEnv)],
      fromBlock: uint(row.fromBlock, 64),
    };
  });
}

export async function configuredProfiles() {
  const path = process.env.TERM_DEPLOYMENTS_FILE;
  if (!path) return undefined;
  return parseProfiles(JSON.parse(await readFile(path, "utf8")));
}

export function selectProfile(
  profiles: Profile[] | undefined,
  id: string | undefined,
) {
  if (!profiles) {
    if (id) throw new Error("Set TERM_DEPLOYMENTS_FILE to select a deployment");
    return undefined;
  }
  if (!id && profiles.length === 1) return profiles[0];
  const profile = profiles.find((entry) => entry.id === id);
  if (!profile)
    throw new Error(
      `Choose --deployment from ${profiles.map((entry) => entry.id).join(", ")}`,
    );
  return profile;
}

export async function listedIds(network: Network) {
  return (
    resolveChains(await readChainFile(), process.env, true).find(
      (row) => row.network === network,
    )?.blueMarketIds ?? []
  );
}
