// Dedicated local Base stack. Never use the shared Envio development containers.
import {
  baseIndexerDirectory,
  baseIndexerProject,
} from "./base-indexer-scope.mjs";
import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import {
  readChainFile,
  resolveChains,
} from "../packages/sdk/src/chain-config.ts";
const base = resolveChains(await readChainFile({}), {}).find(
  (c) => c.chainId === 8453,
);
if (!base?.product.address || !base.product.fromBlock)
  throw Error("No configured Base product");
const root = baseIndexerDirectory;
mkdirSync(root, { recursive: true, mode: 0o700 });
function localSecret(name) {
  const path = root + "/" + name;
  try {
    writeFileSync(path, randomBytes(32).toString("hex"), {
      flag: "wx",
      mode: 0o600,
    });
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
  }
  const value = readFileSync(path, "utf8");
  if (!/^[a-f0-9]{64}$/.test(value))
    throw Error("Invalid local Base service configuration");
  return value;
}
const pg = localSecret("postgres"),
  admin = localSecret("hasura");
const clean = { PATH: process.env.PATH, HOME: process.env.HOME };
const compose = [
  "compose",
  "--env-file",
  "/dev/null",
  "-f",
  "apps/indexer/compose.base.yaml",
  "-p",
  baseIndexerProject,
];
execFileSync("docker", [...compose, "up", "-d", "--pull", "never"], {
  env: { ...clean, BASE_LOCAL_PG_PASSWORD: pg, BASE_LOCAL_ADMIN_SECRET: admin },
  stdio: "inherit",
});
const endpoint = "http://127.0.0.1:8086";
for (let i = 0; i < 45; i++) {
  const ok = await fetch(endpoint + "/healthz")
    .then((r) => r.ok)
    .catch(() => false);
  if (ok) break;
  if (i === 44) throw Error("Base Hasura did not become ready");
  await delay(1000);
}
const rpc = "https://base-rpc.publicnode.com";
const check = await fetch(rpc, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    jsonrpc: "2.0",
    method: "eth_chainId",
    params: [],
    id: 1,
  }),
});
if (Number((await check.json()).result) !== 8453) throw Error("Wrong Base RPC");
const env = {
  ...clean,
  ENVIO_CHAIN_ID: "8453",
  ENVIO_RPC_URL: rpc,
  ENVIO_PRODUCT_ADDRESS: base.product.address,
  ENVIO_PRODUCT_FROM_BLOCK: String(base.product.fromBlock),
  ENVIO_PG_HOST: "127.0.0.1",
  ENVIO_PG_PORT: "5446",
  ENVIO_PG_DATABASE: "base8453",
  ENVIO_PG_USER: "midnight",
  ENVIO_PG_PASSWORD: pg,
  ENVIO_INDEXER_PORT: "9896",
  ENVIO_HASURA: "true",
  HASURA_GRAPHQL_ENDPOINT: endpoint + "/v1/metadata",
  HASURA_EXTERNAL_PORT: "8086",
  HASURA_GRAPHQL_ADMIN_SECRET: admin,
};
const child = spawn(
  process.execPath,
  ["node_modules/envio/bin.mjs", "start", "--config", "config.local.yaml"],
  { cwd: "apps/indexer", env, stdio: ["ignore", "pipe", "pipe"] },
);
for (const stream of [child.stdout, child.stderr])
  stream.on("data", (chunk) =>
    process.stdout.write(
      String(chunk).replaceAll(pg, "[private]").replaceAll(admin, "[private]"),
    ),
  );
for (const signal of ["SIGTERM", "SIGINT"])
  process.once(signal, () => child.kill("SIGTERM"));
child.on("exit", (code) => {
  process.exitCode = code ?? 1;
});
