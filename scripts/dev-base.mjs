// Local web server on loopback. The browser can optionally use an
// existing Ethereum Anvil gateway alongside the Base quote API.
import { baseIndexerDirectory } from "./base-indexer-scope.mjs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { localBaseGraphql } from "../apps/orderbook/src/indexer-headers.ts";
import { existsSync, readFileSync } from "node:fs";
import {
  baseDevEnvironment,
  readOptionalEnv,
} from "../apps/orderbook/src/dev-environment.ts";
import { hostedBooks } from "../apps/orderbook/src/hosted.ts";
import { createBookServer } from "../apps/orderbook/src/server.ts";

const host = "127.0.0.1";
const production = process.argv.includes("--production");
const next = "node_modules/next/dist/bin/next";
const webEnv = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  BOOK_URL: "http://127.0.0.1:8080",
  NEXT_PUBLIC_ANVIL_WALLET: "0",
  NEXT_PUBLIC_ETHEREUM_FORK: "0",
  NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID: "",
  NEXT_DIST_DIR: production
    ? ".data/base-ui-production/.next"
    : ".data/base-ui/.next",
};
const webOptions = { cwd: "apps/web", env: webEnv, stdio: "inherit" };
let ui, server;
function shutdown() {
  ui?.kill("SIGTERM");
  server?.close();
}
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, shutdown);

try {
  const frontend = {
    ...readOptionalEnv("apps/web/.env"),
    ...readOptionalEnv("apps/web/.env.local"),
  };
  const legacy = readOptionalEnv(".env");
  const { book: env, walletConnectProjectId } = baseDevEnvironment({
    shell: process.env,
    backend: readOptionalEnv("apps/orderbook/.env"),
    frontend,
    legacy,
  });
  const forkApiUrl = (
    process.env.ETHEREUM_FORK_API_URL ??
    frontend.ETHEREUM_FORK_API_URL ??
    legacy.ETHEREUM_FORK_API_URL
  )?.trim();
  if (forkApiUrl) {
    const url = URL.parse(forkApiUrl);
    if (
      !url ||
      !["http:", "https:"].includes(url.protocol) ||
      !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
      url.origin !== forkApiUrl.replace(/\/$/, "")
    )
      throw new Error("Invalid ETHEREUM_FORK_API_URL");
    webEnv.ETHEREUM_FORK_API_URL = url.origin;
    webEnv.NEXT_PUBLIC_ETHEREUM_FORK = "1";
  }
  webEnv.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID = walletConnectProjectId;
  if (production) {
    ui = spawn(process.execPath, [next, "build"], webOptions);
    const [status] = await once(ui, "exit");
    if (status !== 0) throw new Error("Next.js build failed.");
  }
  // Never inherit a fork or shared indexer, even when the shell has one set.
  delete process.env.INDEXER_URL;
  delete process.env.INDEXER_ADMIN_SECRET;
  delete process.env.INDEXER_API_KEY;
  delete process.env.BASE_INDEXER_API_KEY;
  const authFile = `${baseIndexerDirectory}/hasura`;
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
  ui = spawn(
    process.execPath,
    production
      ? [next, "start", "--hostname", host, "--port", "5173"]
      : ["dev.mjs", "--port", "5173"],
    webOptions,
  );
  const [status] = await once(ui, "exit");
  if (status) process.exitCode = status;
  server.close();
} catch (error) {
  console.error(
    "Base startup failed.",
    error?.code === "EADDRINUSE"
      ? "Another process is using the API port."
      : /^(?:(?:Missing|Invalid) [A-Z_]+|Next\.js build failed\.)$/.test(
            error?.message,
          )
        ? error.message
        : "Check the Base RPC, verified product, Turso connection and local ports.",
  );
  shutdown();
  process.exitCode = 1;
}
