import { once } from "node:events";
import { type Hex, createPublicClient, custom, zeroAddress } from "viem";
import { expect, test, vi } from "vitest";
import {
  type Network,
  networks,
  parseMarket,
  readDeployment,
} from "../../../packages/sdk/src/index.ts";
import { parseProfiles, selectProfile } from "../../deployment-config.ts";
import { Book } from "./book.ts";
import { createBookServer } from "./server.ts";
import { QuoteStore } from "./store.ts";

const wrongChain = createPublicClient({
  transport: custom({
    async request({ method }) {
      if (method === "eth_chainId") return "0x1";
      throw new Error("Unexpected call after chain mismatch");
    },
  }),
});

test("rejects mismatched chain before loading a product", async () => {
  await expect(
    readDeployment(wrongChain, {
      network: "base",
      chainId: 8453,
      product: zeroAddress,
    }),
  ).rejects.toThrow("Expected signing chain 8453, RPC returned 1");
});

test("profiles distinguish a chain from a fork signing domain and reject duplicates", () => {
  const eth = {
    id: "eth-fork",
    network: "ethereum",
    chainId: 31337,
    product: zeroAddress,
    readRpcEnv: "ETH_RPC",
    fromBlock: 1,
  };
  const base = {
    ...eth,
    id: "base-fork",
    network: "base",
    chainId: 31338,
    readRpcEnv: "BASE_RPC",
  };
  const env = {
    ETH_RPC: "http://localhost:8545",
    BASE_RPC: "http://localhost:8546",
  };
  const profiles = parseProfiles([eth, base], env);
  expect(() => selectProfile(profiles, undefined)).toThrow(
    "Choose --deployment",
  );
  expect(selectProfile(profiles, "base-fork")?.chainId).toBe(31338);
  expect(() => parseProfiles([eth, { ...eth, id: "eth-alias" }], env)).toThrow(
    "Duplicate signing chain and product address",
  );
});

test("a shared quote book routes reads to the selected deployment", async () => {
  const makeBook = (network: Network) => {
    const pin = networks[network];
    const market = parseMarket(pin.market);
    const wrappedIndex = market.collateralParams.findIndex(
      ({ token }) => token === pin.wrappedCollateral,
    );
    return new Book(
      wrongChain,
      {
        network,
        chainId: pin.chainId,
        supportsExactApr: network === "base",
        product: zeroAddress,
        core: market.midnight,
        blueFactory: pin.blueFactory as Hex,
        blue: pin.blue as Hex,
        tradingMarketId: pin.demoBlueMarket as Hex,
        policyHash: pin.demoBlueMarket as Hex,
        market,
        wrapped: market.collateralParams[wrappedIndex].token,
        wrappedIndex,
        loanSymbol: "USDC",
        loanDecimals: 6,
        collateralDecimals: 18,
        collateralSymbol: "WETH",
        tenors: pin.tenors,
      },
      new QuoteStore("unused"),
      BigInt(pin.blockNumber),
    );
  };
  const eth = makeBook("ethereum");
  const base = makeBook("base");
  const ethGet = vi.spyOn(eth, "get").mockResolvedValue(null);
  const baseGet = vi.spyOn(base, "get").mockResolvedValue(null);
  const original = globalThis.fetch;
  const rest = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation((url, options) =>
      String(url).startsWith("https://api.morpho.org/")
        ? Promise.resolve(Response.json({ data: [], cursor: null }))
        : original(url, options),
    );
  const server = createBookServer(
    new Map([
      ["eth", eth],
      ["base", base],
    ]),
  ).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const bound = server.address();
    if (!bound || typeof bound === "string")
      throw new Error("Server did not bind");
    const origin = `http://127.0.0.1:${bound.port}`;
    const path = `${origin}/quotes/0x${"00".repeat(32)}`;
    const response = await fetch(`${origin}/deployments`);
    const deployments = await response.json();
    expect(deployments).toMatchObject([
      { supportsExactApr: false },
      { supportsExactApr: true },
    ]);
    expect(
      deployments.map(
        (row: { canonicalChainId: number }) => row.canonicalChainId,
      ),
    ).toEqual([1, 8453]);
    expect((await fetch(path)).status).toBe(400);
    expect((await fetch(`${path}?deployment=base`)).status).toBe(404);
    expect(baseGet).toHaveBeenCalledTimes(1);
    expect(ethGet).toHaveBeenCalledTimes(0);
    const invalidWallet = await fetch(
      `${origin}/positions?deployment=base&wallet=not-an-address`,
    );
    expect(invalidWallet.status).toBe(400);
    const positions = await fetch(
      `${origin}/positions?deployment=base&wallet=${zeroAddress}`,
    );
    expect(positions.status).toBe(200);
    expect(await positions.json()).toMatchObject({
      source: "morpho",
      scope: "wallet",
      positions: [],
    });
    expect(rest).toHaveBeenCalledWith(
      expect.stringContaining(`/users/${zeroAddress}/positions?chain_ids=8453`),
      expect.anything(),
    );
  } finally {
    rest.mockRestore();
    server.close();
    await once(server, "close");
  }
});

test("hosted deployment filter and book lookup never substitute another chain's product", async () => {
  const books = new Map<string, Book>();
  const chains = (["ethereum", "base"] as const).map((network) => {
    const { chainId } = networks[network];
    const book = new Book(
      wrongChain,
      {
        network,
        chainId,
        product: zeroAddress,
        market: parseMarket(networks[network].market),
        policyHash: networks[network].demoBlueMarket,
        tradingMarketId: networks[network].demoBlueMarket,
        tenors: [86400],
      } as unknown as Book["deployment"],
      new QuoteStore("unused-" + network),
      0n,
    );
    vi.spyOn(book, "snapshot").mockResolvedValue({
      timestamp: 1n,
      blockNumber: 1n,
      stale: false,
    });
    vi.spyOn(book, "get").mockResolvedValue(null);
    books.set(network, book);
    return { network, chainId, blueMarketId: "0x" + "a".repeat(64) };
  });
  const server = createBookServer(books, undefined, undefined, {
    origin: "https://web.example",
    chains,
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const bound = server.address();
    if (!bound || typeof bound === "string") throw Error("missing port");
    const url = `http://127.0.0.1:${bound.port}`;
    const path = url + "/quotes/0x" + "1".repeat(64);
    expect(
      await (await fetch(url + "/deployments?chainId=1")).json(),
    ).toMatchObject([{ id: "ethereum", chainId: 1 }]);
    expect((await fetch(path + "?chainId=1&deployment=base")).status).toBe(400);
    expect((await fetch(path + "?chainId=8453")).status).toBe(404);
    expect(books.get("base")?.get).toHaveBeenCalledOnce();
    expect(books.get("ethereum")?.get).not.toHaveBeenCalled();
    const base = books.get("base");
    if (!base) throw new Error("missing base book");
    const secondId = ("0x" + "2".repeat(64)) as Hex;
    const second = new Book(
      base.client,
      { ...base.deployment, tradingMarketId: secondId },
      new QuoteStore("unused-second"),
      0n,
    );
    const readSecond = vi.spyOn(second, "get").mockResolvedValue(null);
    books.set("second", second);
    const selected = path + "?chainId=8453&tradingMarketId=" + secondId;
    expect((await fetch(path + "?chainId=8453")).status).toBe(400);
    expect((await fetch(selected + "&deployment=base")).status).toBe(400);
    expect(readSecond).not.toHaveBeenCalled();
    expect((await fetch(selected)).status).toBe(404);
    expect(readSecond).toHaveBeenCalledOnce();
    expect(base.get).toHaveBeenCalledOnce();
    books.delete("second");
    expect((await fetch(selected)).status).toBe(404);
    expect(base.get).toHaveBeenCalledOnce();
    books.delete("base");
    expect((await fetch(path + "?chainId=8453")).status).toBe(404);
    expect((await fetch(path)).status).toBe(400);
    expect(books.get("ethereum")?.get).not.toHaveBeenCalled();
  } finally {
    server.close();
    await once(server, "close");
  }
});
