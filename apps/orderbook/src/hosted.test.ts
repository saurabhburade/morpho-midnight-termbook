import { once } from "node:events";
import { expect, test } from "vitest";
import chainsConfig from "../../../packages/sdk/chains.json" with {
  type: "json",
};
import { getAddress, zeroAddress } from "viem";
import { hostedConfig, hostedBooks } from "./hosted.ts";
import { createBookServer } from "./server.ts";

const chains = [
  { network: "base", chainId: 8453 },
  { network: "ethereum", chainId: 1 },
] as const;
const rows = chains.map((c) => ({
  ...c,
  blueMarketIds: ["0x" + "12".repeat(32)],
  rpcUrls: [{ env: c.network.toUpperCase() + "_READ_RPC_URL" }],
  indexerUrl: { env: c.network.toUpperCase() + "_INDEXER_URL" },
}));
const config = {
  BASE_PRODUCT_ADDRESS: "0x" + "01".repeat(20),
  BASE_PRODUCT_FROM_BLOCK: "123",

  WEB_ORIGIN: "https://web.example",
  BASE_INDEXER_URL: "https://index.example/v1/graphql",
  BASE_READ_RPC_URL: "https://rpc.example",
  TURSO_DATABASE_URL: "libsql://db.example",
  TURSO_AUTH_TOKEN: "test",
};
test("product activation is independent per chain and enforces required settings", () => {
  expect(hostedConfig(config, rows).profiles.map((p) => p.fromBlock)).toEqual([
    123n,
  ]);
  expect(
    hostedConfig({ ...config, BASE_PRODUCT_ADDRESS: "" }, rows).database,
  ).toBeUndefined();
  for (const key of [
    "BASE_PRODUCT_FROM_BLOCK",
    "BASE_READ_RPC_URL",
    "WEB_ORIGIN",
    "TURSO_DATABASE_URL",
    "TURSO_AUTH_TOKEN",
  ])
    expect(() => hostedConfig({ ...config, [key]: "" }, rows)).toThrow(key);
  const both = hostedConfig(
    {
      ...config,
      ETHEREUM_READ_RPC_URL: "https://eth.example",
      ETHEREUM_INDEXER_URL: "https://eth-index.example",
    },
    [
      rows[0],
      {
        ...rows[1],
        product: {
          address: config.BASE_PRODUCT_ADDRESS,

          fromBlock: "456",
        },
      },
    ],
  );
  expect(both.profiles.map((p) => [p.chainId, p.indexerUrl])).toEqual([
    [8453, config.BASE_INDEXER_URL],
    [1, "https://eth-index.example"],
  ]);
  expect(JSON.stringify(both.chains)).not.toContain("https://");
});
test("public-only boot needs no database, RPC or product and rejects unsupported or ambiguous routes", async () => {
  const hosted = await hostedBooks({
    WEB_ORIGIN: config.WEB_ORIGIN,
    BOOK_PUBLIC_ONLY: "1",
  });
  expect(hosted.books.size).toBe(0);
  const server = createBookServer(
    hosted.books,
    undefined,
    undefined,
    hosted,
  ).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const bound = server.address();
    if (!bound || typeof bound === "string") throw Error("missing port");
    const url = "http://127.0.0.1:" + bound.port;
    expect(
      await (await fetch(url + "/deployments?includeChains=1")).json(),
    ).toEqual({ chains, deployments: [] });
    expect(await (await fetch(url + "/chains?chainId=1")).json()).toEqual([
      chains[1],
    ]);
    expect((await fetch(url + "/book?chainId=1")).status).toBe(404);
    expect((await fetch(url + "/history?deployment=base")).status).toBe(404);
    expect((await fetch(url + "/positions?wallet=" + zeroAddress)).status).toBe(
      400,
    );
    expect(
      (await fetch(url + "/book?chainId=8453&deployment=ethereum")).status,
    ).toBe(400);
    expect((await fetch(url + "/chains?chainId=10")).status).toBe(400);
  } finally {
    server.close();
    await once(server, "close");
  }
});
test("health and cross-origin preflights use the configured browser origin", async () => {
  const server = createBookServer(new Map(), undefined, undefined, {
    origin: config.WEB_ORIGIN,
    chains: [chains[0]],
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const bound = server.address();
    if (!bound || typeof bound === "string") throw Error("missing port");
    const url = "http://127.0.0.1:" + bound.port;
    expect(await (await fetch(url + "/health")).json()).toEqual({ ok: true });
    const response = await fetch(url + "/morpho/graphql", {
      method: "OPTIONS",
      headers: { Origin: config.WEB_ORIGIN },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe(
      config.WEB_ORIGIN,
    );
    expect(
      (
        await fetch(url + "/deployments", {
          headers: { Origin: "https://other.example" },
        })
      ).status,
    ).toBe(403);
  } finally {
    server.close();
    await once(server, "close");
  }
});

test("one chain can serve several trading markets without per-token environment settings", () => {
  const markets = [1, 2].map((n) => "0x" + String(n).repeat(64));
  const setup = (entries: unknown) =>
    hostedConfig(config, [{ ...rows[0], blueMarketIds: entries }]).profiles[0];
  expect(setup(markets).blueMarketIds).toEqual(markets);
  expect(setup(markets.slice(1)).blueMarketIds).toEqual([markets[1]]);
  expect(setup([]).blueMarketIds).toEqual([]);
  expect(() => setup([...markets, markets[0]])).toThrow("duplicate");
  expect(() => setup([{}])).toThrow();
});

test("the bundled Base book starts with the local launcher and minimal Fly settings", async () => {
  const { readChainFile } = await import(
    "../../../packages/sdk/src/chain-config.ts"
  );
  const settings = await readChainFile({});
  const env = {
    TURSO_DATABASE_URL: config.TURSO_DATABASE_URL,
    TURSO_AUTH_TOKEN: "test",
  };
  const local = hostedConfig(env, settings, true);
  expect(local.origin).toBe("http://127.0.0.1:5173");
  expect(local.chains.map((c) => c.chainId)).toEqual([8453, 1]);
  expect(local.profiles).toHaveLength(1);
  const pin = chainsConfig.find((c) => c.chainId === 8453)?.product;
  expect(local.profiles[0]).toMatchObject({
    chainId: 8453,
    product: getAddress(pin?.address ?? ""),
    runtimeHash: pin?.runtimeHash,
    fromBlock: BigInt(pin?.fromBlock ?? 0),
    rpcUrls: ["https://mainnet.base.org", "https://base-rpc.publicnode.com"],
    archiveRpcUrls: [],
    indexerUrl: undefined,
  });
  expect(() =>
    hostedConfig({ ...env, WEB_ORIGIN: local.origin }, settings),
  ).toThrow("WEB_ORIGIN");
  expect(
    hostedConfig({ ...env, WEB_ORIGIN: config.WEB_ORIGIN }, settings),
  ).toEqual({ ...local, origin: config.WEB_ORIGIN });
});

test("a shared HTTPS indexer remains optional when a chain has no dedicated endpoint", () => {
  const env = { ...config, BASE_INDEXER_URL: "" };
  const shared = "https://shared.example/v1/graphql";
  expect(
    hostedConfig({ ...env, INDEXER_URL: "" }, rows).profiles[0].indexerUrl,
  ).toBeUndefined();
  expect(
    hostedConfig({ ...env, INDEXER_URL: shared }, rows).profiles[0],
  ).toMatchObject({ indexerUrl: shared });
  expect(
    hostedConfig({ ...config, INDEXER_URL: shared }, rows).profiles[0],
  ).toMatchObject({ indexerUrl: config.BASE_INDEXER_URL });
  expect(() =>
    hostedConfig({ ...env, INDEXER_URL: "http://shared.example" }, rows),
  ).toThrow("Invalid INDEXER_URL");
});
