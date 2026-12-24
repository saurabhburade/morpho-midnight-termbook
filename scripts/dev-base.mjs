// Production web bundle on loopback, backed by one real Base quote API.
// No Anvil gateway, fork indexer, wallet keys or relay are loaded here.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { localBaseGraphql } from "../apps/orderbook/src/indexer-headers.ts";
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { hostedBooks } from "../apps/orderbook/src/hosted.ts";
import { createBookServer } from "../apps/orderbook/src/server.ts";

const host = "127.0.0.1";
const vite = join(
  dirname(
    createRequire(new URL("../apps/web/package.json", import.meta.url)).resolve(
      "vite/package.json",
    ),
  ),
  "bin/vite.js",
);
const webEnv = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  BOOK_URL: "http://127.0.0.1:8080",
  VITE_ANVIL_WALLET: "0",
  VITE_BASE_TRADING: "1",
  VITE_WALLETCONNECT_PROJECT_ID: "",
  VITE_BOOK_URL: "",
};
const output = ".data/base-ui";
const web = (args) =>
  spawn(process.execPath, [vite, ...args, "--outDir", output], {
    cwd: "apps/web",
    env: webEnv,
    stdio: "inherit",
  });
let ui, server;
function shutdown() {
  ui?.kill("SIGTERM");
  server?.close();
}
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, shutdown);

try {
  const local = parseEnv(readFileSync(".env", "utf8"));
  const projectId =
    process.env.WALLETCONNECT_PROJECT_ID || local.WALLETCONNECT_PROJECT_ID;
  if (projectId && /^[0-9a-f]{32}$/i.test(projectId))
    webEnv.VITE_WALLETCONNECT_PROJECT_ID = projectId;
  const env = {};
  for (const name of [
    "TURSO_DATABASE_URL",
    "TURSO_AUTH_TOKEN",
    "BASE_READ_RPC_URL",
    "BASE_READ_RPC_FALLBACK_URL",
    "BASE_ARCHIVE_RPC_URL",
    "BASE_ARCHIVE_RPC_FALLBACK_URL",
    "BASE_INDEXER_URL",
    "BASE_INDEXER_API_KEY",
  ]) {
    env[name] = process.env[name] || local[name];
  }
  // Never inherit a fork or shared indexer, even when the shell has one set.
  delete process.env.INDEXER_URL;
  delete process.env.INDEXER_ADMIN_SECRET;
  delete process.env.INDEXER_API_KEY;
  delete process.env.BASE_INDEXER_API_KEY;
  const authFile = ".data/envio-base-v4/hasura";
  if (env.BASE_INDEXER_URL) {
    if (env.BASE_INDEXER_API_KEY)
      process.env.BASE_INDEXER_API_KEY = env.BASE_INDEXER_API_KEY;
  } else if (existsSync(authFile)) {
    process.env.INDEXER_URL = localBaseGraphql;
    process.env.INDEXER_ADMIN_SECRET = readFileSync(authFile, "utf8");
  }
  const hosted = await hostedBooks(env, true);
  server = createBookServer(hosted.books, undefined, undefined, hosted);
  server.listen(8080, host);
  await once(server, "listening");
  console.log(
    "Base 8453 quote API ready on loopback. History:",
    env.BASE_INDEXER_URL
      ? "Envio"
      : process.env.INDEXER_URL
        ? "local Envio with Base RPC fallback"
        : "Base RPC",
  );
  ui = web(["build", "--logLevel", "error"]);
  if ((await once(ui, "exit"))[0] !== 0) throw Error("Build failed");
  ui = web(["preview", "--host", host, "--port", "5173", "--strictPort"]);
  const [status] = await once(ui, "exit");
  if (status) process.exitCode = status;
  server.close();
} catch (error) {
  console.error(
    "Base startup failed.",
    error?.code === "EADDRINUSE"
      ? "Another process is using the API port."
      : /^(Missing|Invalid) [A-Z_]+$/.test(error?.message)
        ? error.message
        : "Check the Base RPC, verified product, Turso connection and local ports.",
  );
  shutdown();
  process.exitCode = 1;
}
