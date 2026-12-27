import { afterEach, expect, test, vi } from "vitest";
import { decodeFunctionData, encodeFunctionResult } from "viem";
import { productAbi } from "../../../packages/sdk/src/abi.generated.ts";
import { GET, POST } from "./app/api/[...path]/route";

const origin = "https://terminal.example";
const book = "https://book.example";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("the deployment registry uses the configured quote book and preserves the chain filter", async () => {
  vi.stubEnv("BOOK_URL", book);
  const fetch = vi.fn(async (url: URL) => {
    expect(url.href).toBe(`${book}/deployments?chainId=8453&includeChains=1`);
    return Response.json({ chains: [{ chainId: 8453 }], deployments: [] });
  });
  vi.stubGlobal("fetch", fetch);
  const response = await GET(
    new Request(`${origin}/api/deployments?chainId=8453&includeChains=1`),
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toMatchObject({ chains: [{ chainId: 8453 }] });
});

test("quote submissions preserve the browser origin and upstream rejection", async () => {
  vi.stubEnv("BOOK_URL", book);
  const fetch = vi.fn(async (url: URL, init: RequestInit) => {
    expect(url.href).toBe(`${book}/quotes`);
    expect(new Headers(init.headers).get("origin")).toBe(origin);
    expect(await new Response(init.body).json()).toEqual({ quote: {} });
    return Response.json({ error: "Origin not allowed" }, { status: 403 });
  });
  vi.stubGlobal("fetch", fetch);
  const response = await POST(
    new Request(`${origin}/api/quotes`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ quote: {} }),
    }),
  );
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: "Origin not allowed" });
});

test("the hosted API does not proxy development wallet endpoints", async () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("NEXT_PUBLIC_ETHEREUM_FORK", "0");
  vi.stubEnv("BOOK_URL", book);
  vi.stubEnv("ETHEREUM_FORK_API_URL", "http://127.0.0.1:8081");
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const response = await POST(
    new Request(`${origin}/api/dev/rpc`, { method: "POST" }),
  );
  expect(response.status).toBe(404);
  expect(fetch).not.toHaveBeenCalled();
});

const local = "http://127.0.0.1:5173";
const fork = "http://127.0.0.1:8081";

function combinedDevelopment() {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("BOOK_URL", book);
  vi.stubEnv("ETHEREUM_FORK_API_URL", fork);
}

test("the local production build can read the fork registry and wallet RPC", async () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("NEXT_PUBLIC_ETHEREUM_FORK", "1");
  vi.stubEnv("BOOK_URL", book);
  vi.stubEnv("ETHEREUM_FORK_API_URL", fork);
  const deployment = { chainId: 31337, id: "anvil-ethereum" };
  const rpc = { jsonrpc: "2.0", id: 1, result: "0x7a69" };
  const fetch = vi.fn(async (url: URL) =>
    Response.json(url.pathname === "/dev/rpc" ? rpc : [deployment]),
  );
  vi.stubGlobal("fetch", fetch);
  const registry = "/api/deployments?chainId=31337&includeChains=1";
  expect((await GET(new Request(`${origin}${registry}`))).status).toBe(403);
  expect(fetch).not.toHaveBeenCalled();
  expect(await (await GET(new Request(`${local}${registry}`))).json()).toEqual({
    chains: [{ chainId: 31337, network: "ethereum" }],
    deployments: [deployment],
  });
  const readRpc = (origin: string) =>
    POST(
      new Request(`${local}/api/dev/rpc`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId" }),
      }),
    );
  expect((await readRpc(origin)).status).toBe(403);
  expect(await (await readRpc(local)).json()).toEqual(rpc);
  expect(fetch.mock.calls.map(([url]) => url.href)).toEqual([
    `${fork}/deployments?chainId=31337`,
    `${fork}/dev/rpc`,
  ]);
});

test("the development registry lists Base and the Ethereum fork together", async () => {
  combinedDevelopment();
  const baseDeployment = { chainId: 8453, id: "base-market" };
  const forkDeployment = { chainId: 31337, id: "anvil-ethereum" };
  const fetch = vi.fn(async (url: URL) =>
    url.origin === book
      ? Response.json({
          chains: [{ chainId: 8453, network: "base" }],
          deployments: [baseDeployment],
        })
      : Response.json([forkDeployment]),
  );
  vi.stubGlobal("fetch", fetch);
  const response = await GET(
    new Request(`${local}/api/deployments?includeChains=1`),
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    chains: [
      { chainId: 8453, network: "base" },
      { chainId: 31337, network: "ethereum" },
    ],
    deployments: [baseDeployment, forkDeployment],
  });
  expect(fetch.mock.calls.map(([url]) => url.href)).toEqual([
    `${book}/deployments?chainId=8453&includeChains=1`,
    `${fork}/deployments?chainId=31337`,
  ]);
});

test("a legacy fork book gets tick spacing from the selected market at its snapshot block", async () => {
  combinedDevelopment();
  const product = `0x${"11".repeat(20)}` as const;
  const tradingMarketId = `0x${"22".repeat(32)}` as const;
  const payload = {
    chainId: 31337,
    product,
    tradingMarketId,
    tenor: 2592000,
    snapshot: { blockNumber: "100", timestamp: "200", stale: false },
    bids: [],
    asks: [],
  };
  const path = "/book?deployment=anvil-ethereum&tenor=2592000";
  const fetch = vi.fn(async (input: URL | string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.pathname === "/book") return Response.json(payload);
    expect(url.href).toBe(`${fork}/dev/rpc`);
    const call = JSON.parse(init?.body as string);
    expect(call.method).toBe("eth_call");
    expect(call.params[0].to).toBe(product);
    expect(call.params[1]).toBe("0x64");
    expect(
      decodeFunctionData({ abi: productAbi, data: call.params[0].data }),
    ).toEqual({
      functionName: "marketTerms",
      args: [tradingMarketId, 2592000, 200n],
    });
    return Response.json({
      jsonrpc: "2.0",
      id: call.id,
      result: encodeFunctionResult({
        abi: productAbi,
        functionName: "marketTerms",
        result: {
          marketId: tradingMarketId,
          maturity: 2592200n,
          settlementFee: 0n,
          continuousFee: 0,
          tickSpacing: 4,
          initialized: false,
        },
      }),
    });
  });
  vi.stubGlobal("fetch", fetch);
  const response = await GET(new Request(`${local}/api${path}`));
  expect(await response.json()).toEqual({ ...payload, tickSpacing: 4 });
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("current fork books and stale snapshots pass through without a pricing lookup", async () => {
  combinedDevelopment();
  const path = "/book?deployment=anvil-ethereum&tenor=2592000";
  const current = { tickSpacing: 4, snapshot: { stale: false } };
  const stale = { snapshot: { stale: true } };
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json(current))
    .mockResolvedValueOnce(Response.json(stale));
  vi.stubGlobal("fetch", fetch);
  expect(await (await GET(new Request(`${local}/api${path}`))).json()).toEqual(
    current,
  );
  expect(await (await GET(new Request(`${local}/api${path}`))).json()).toEqual(
    stale,
  );
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("the Base registry remains available when the fork gateway is offline", async () => {
  combinedDevelopment();
  const fetch = vi.fn(async (url: URL) => {
    if (url.origin === fork) throw new Error("Connection refused");
    return Response.json({
      chains: [{ chainId: 8453 }],
      deployments: [{ id: "base-market" }],
    });
  });
  vi.stubGlobal("fetch", fetch);
  const response = await GET(
    new Request(`${local}/api/deployments?includeChains=1`),
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    chains: [{ chainId: 8453 }],
    deployments: [{ id: "base-market" }],
  });
});

test("quote and indexer requests are routed by deployment and chain", async () => {
  combinedDevelopment();
  const fetch = vi.fn(async (_url: URL) => Response.json({}));
  vi.stubGlobal("fetch", fetch);
  const paths = [
    "/book?deployment=base-market&tenor=2592000",
    "/history?deployment=anvil-ethereum&tenor=2592000",
    "/blue-funding-sources?chainId=31337&wallet=example",
  ];
  for (const path of paths) {
    expect((await GET(new Request(`${local}/api${path}`))).status).toBe(200);
  }
  expect(fetch.mock.calls.map(([url]) => url.href)).toEqual([
    book + paths[0],
    fork + paths[1],
    fork + paths[2],
  ]);
  expect(
    (
      await GET(
        new Request(`${local}/api/book?deployment=anvil-ethereum&chainId=8453`),
      )
    ).status,
  ).toBe(400);
  expect(fetch).toHaveBeenCalledTimes(3);
});

test("an older fork gateway supplies principal and APR through scoped fill history", async () => {
  combinedDevelopment();
  const wallet = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
  const deployment = {
    id: "anvil-ethereum",
    chainId: 31337,
    product: "0x01",
    tradingMarketId: "0x02",
    tenors: [2592000, 7776000],
  };
  const row = {
    id: "0x03",
    side: "lend",
    openedAt: 10,
    credit: "100537291",
    debt: "0",
  };
  const modern = { ...row, id: "0x04", principal: null, fixedApr: null };
  const multiFill = { ...row, id: "0x05" };
  const fill = {
    marketId: row.id,
    maker: "0x06",
    taker: wallet,
    buy: false,
    tenor: 2592000,
    executionTimestamp: "10",
    units: row.credit,
    buyerAssets: "100000000",
    sellerAssets: "99000000",
  };
  const fetch = vi.fn(async (url: URL) => {
    expect(url.origin).toBe(fork);
    if (url.pathname === "/positions")
      return Response.json([row, modern, multiFill]);
    if (url.pathname === "/deployments") return Response.json([deployment]);
    expect(url.pathname).toBe("/history");
    expect(url.searchParams.get("deployment")).toBe(deployment.id);
    const tenor = Number(url.searchParams.get("tenor"));
    return Response.json({
      ...deployment,
      source: "rpc",
      start: "0",
      snapshot: { blockNumber: "100" },
      fills: [
        ...(tenor === fill.tenor
          ? [fill, { ...fill, marketId: modern.id }]
          : []),
        { ...fill, marketId: multiFill.id, tenor },
      ],
    });
  });
  vi.stubGlobal("fetch", fetch);
  const response = await GET(
    new Request(
      `${local}/api/positions?deployment=${deployment.id}&wallet=${wallet}`,
    ),
  );
  expect(response.status).toBe(200);
  const [recovered, explicit, ambiguous] = await response.json();
  expect(recovered).toMatchObject({ ...row, principal: "100000000" });
  expect(recovered.fixedApr).toBeCloseTo(6.53704, 5);
  expect(explicit).toEqual(modern);
  expect(ambiguous).toEqual(multiFill);
});

test("combined wallet RPC accepts the local frontend and rejects a foreign origin", async () => {
  combinedDevelopment();
  const send = (origin: string) =>
    POST(
      new Request(`${local}/api/dev/rpc`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "eth_chainId",
          params: [],
        }),
      }),
    );
  const fetch = vi.fn(async (url: URL, init: RequestInit) => {
    expect(url.href).toBe(`${fork}/dev/rpc`);
    expect(new Headers(init.headers).has("origin")).toBe(false);
    return Response.json({ jsonrpc: "2.0", id: 1, result: "0x7a69" });
  });
  vi.stubGlobal("fetch", fetch);
  expect((await send(origin)).status).toBe(403);
  expect(fetch).not.toHaveBeenCalled();
  expect(await (await send(local)).json()).toMatchObject({ result: "0x7a69" });
  expect(fetch).toHaveBeenCalledOnce();
});
