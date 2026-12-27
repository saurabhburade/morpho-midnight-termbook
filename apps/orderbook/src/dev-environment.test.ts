import { expect, test } from "vitest";
import { baseDevEnvironment } from "./dev-environment.ts";

const frontendProjectId = "a".repeat(32);
const legacyProjectId = "b".repeat(32);

test("local Base prioritizes shell then service settings and keeps backend values out of the web setting", () => {
  const { book, walletConnectProjectId } = baseDevEnvironment({
    shell: { TURSO_AUTH_TOKEN: "shell-token", BASE_INDEXER_URL: "" },
    backend: {
      TURSO_DATABASE_URL: "libsql://service.example",
      TURSO_AUTH_TOKEN: "service-token",
      BASE_INDEXER_URL: "https://indexer.example/v1/graphql",
      VITE_WALLETCONNECT_PROJECT_ID: "c".repeat(32),
    },
    frontend: {
      NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID: frontendProjectId,
      VITE_WALLETCONNECT_PROJECT_ID: "d".repeat(32),
      TURSO_DATABASE_URL: "libsql://web.example",
      BASE_INDEXER_API_KEY: "misplaced-key",
    },
    legacy: {
      TURSO_DATABASE_URL: "libsql://legacy.example",
      BASE_READ_RPC_URL: "https://legacy-rpc.example",
      INDEXER_URL: "http://127.0.0.1:8081/v1/graphql",
      WALLETCONNECT_PROJECT_ID: legacyProjectId,
    },
  });
  expect(book).toEqual({
    TURSO_DATABASE_URL: "libsql://service.example",
    TURSO_AUTH_TOKEN: "shell-token",
    BASE_INDEXER_URL: "",
    BASE_READ_RPC_URL: "https://legacy-rpc.example",
  });
  expect(walletConnectProjectId).toBe(frontendProjectId);
});

test("local Base preserves old public Reown IDs and explicit shell overrides", () => {
  const config = {
    shell: {},
    backend: {},
    frontend: {},
    legacy: { WALLETCONNECT_PROJECT_ID: legacyProjectId },
  };
  expect(baseDevEnvironment(config).walletConnectProjectId).toBe(
    legacyProjectId,
  );
  expect(
    baseDevEnvironment({
      ...config,
      shell: { WALLETCONNECT_PROJECT_ID: legacyProjectId },
      frontend: { VITE_WALLETCONNECT_PROJECT_ID: frontendProjectId },
    }).walletConnectProjectId,
  ).toBe(legacyProjectId);
  expect(
    baseDevEnvironment({
      ...config,
      shell: { NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID: "" },
      frontend: { VITE_WALLETCONNECT_PROJECT_ID: frontendProjectId },
    }).walletConnectProjectId,
  ).toBe("");
});
