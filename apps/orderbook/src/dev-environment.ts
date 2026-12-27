import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

export function readOptionalEnv(path: string): NodeJS.ProcessEnv {
  try {
    return parseEnv(readFileSync(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

export function baseDevEnvironment({
  shell,
  backend,
  frontend,
  legacy,
}: {
  shell: NodeJS.ProcessEnv;
  backend: NodeJS.ProcessEnv;
  frontend: NodeJS.ProcessEnv;
  legacy: NodeJS.ProcessEnv;
}) {
  const book: NodeJS.ProcessEnv = {};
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
    const value = shell[name] ?? backend[name] ?? legacy[name];
    if (value !== undefined) book[name] = value;
  }

  const projectId =
    (
      shell.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ??
      shell.VITE_WALLETCONNECT_PROJECT_ID ??
      shell.WALLETCONNECT_PROJECT_ID ??
      frontend.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ??
      frontend.VITE_WALLETCONNECT_PROJECT_ID ??
      legacy.WALLETCONNECT_PROJECT_ID
    )?.trim() ?? "";

  return {
    book,
    walletConnectProjectId: /^[0-9a-f]{32}$/i.test(projectId) ? projectId : "",
  };
}
