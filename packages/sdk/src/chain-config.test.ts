import { afterEach, expect, test, vi } from "vitest";
import { zeroAddress } from "viem";
import { forkUpstream, resolveChains } from "./chain-config.ts";
import { readClient } from "./read-client.ts";

const base = {
  network: "base",
  chainId: 8453,
  rpcUrls: [{ env: "PRIMARY" }, "https://second.example", { env: "OPTIONAL" }],
  archiveRpcUrls: [{ env: "ARCHIVE" }],
  indexerUrl: { env: "INDEX" },
};
afterEach(() => vi.unstubAllGlobals());
test("ordered public and private RPCs resolve without a product", () => {
  const env = {
    PRIMARY: "https://first.example",
    ARCHIVE: "https://history.example",
    INDEX: "https://index.example",
  };
  expect(resolveChains([base], env)[0]).toMatchObject({
    rpcUrls: [env.PRIMARY, "https://second.example"],
    archiveRpcUrls: [env.ARCHIVE],
    indexerUrl: env.INDEX,
    product: {},
  });
  expect(() => resolveChains([base, base], env)).toThrow("duplicate");
  expect(() => resolveChains([{ ...base, chainId: 1 }])).toThrow("chain");
  expect(() => resolveChains([{ ...base, network: "other" }])).toThrow(
    "Unsupported",
  );
  expect(() =>
    resolveChains([base], { PRIMARY: "http://secret.invalid" }),
  ).toThrow("HTTPS");
});
test("fork selection advances only to an archive which passes verification", async () => {
  const probe = vi
    .fn()
    .mockRejectedValueOnce(new Error("wrong chain"))
    .mockResolvedValueOnce({ chainId: 8453 });
  const result = await forkUpstream(
    "base",
    {
      BASE_ARCHIVE_RPC_URL: "https://bad.example",
      BASE_ARCHIVE_RPC_FALLBACK_URL: "https://good.example",
    },
    probe,
  );
  expect(result.url).toBe("https://good.example");
  expect(probe.mock.calls).toEqual([
    ["https://bad.example", "base"],
    ["https://good.example", "base"],
  ]);
});
test("real viem transport skips wrong chains and retries normal and historical reads in order", async () => {
  const calls: string[] = [];
  const client = readClient({
    chainId: 8453,
    rpcUrls: [
      "https://wrong.example",
      "https://down.example",
      "https://read.example",
    ],
    archiveRpcUrls: ["https://pruned.example", "https://archive.example"],
  });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const host = new URL(url).hostname.split(".")[0];
    const batch = JSON.parse(String(init.body)) as {
      method: string;
      id: number;
    }[];
    return Response.json(
      batch.map(({ method, id }) => {
        calls.push(host + "/" + method);
        const envelope = { id, jsonrpc: "2.0" };
        if (method === "eth_chainId")
          return { ...envelope, result: host === "wrong" ? "0x1" : "0x2105" };
        if (host === "pruned" || host === "down")
          return {
            ...envelope,
            error: { code: -32000, message: "unavailable" },
          };
        if (method === "eth_getTransactionReceipt")
          return { ...envelope, result: null };
        return { ...envelope, result: method === "eth_getLogs" ? [] : "0x7" };
      }),
    );
  });
  expect(await client.getBlockNumber()).toBe(7n);
  expect(calls).toEqual([
    "wrong/eth_chainId",
    "down/eth_chainId",
    "down/eth_blockNumber",
    "read/eth_chainId",
    "read/eth_blockNumber",
  ]);
  calls.length = 0;
  expect(
    await client.getBalance({ address: zeroAddress, blockNumber: 42n }),
  ).toBe(7n);
  expect(calls).toEqual([
    "pruned/eth_chainId",
    "pruned/eth_getBalance",
    "archive/eth_chainId",
    "archive/eth_getBalance",
  ]);
  calls.length = 0;
  expect(await client.getLogs({ fromBlock: 42n, toBlock: 43n })).toEqual([]);
  expect(calls.at(-1)).toBe("archive/eth_getLogs");
  await expect(
    client.getTransactionReceipt({ hash: "0x1234" }),
  ).rejects.toMatchObject({ name: "TransactionReceiptNotFoundError" });
});
test("all wrong chain providers fail closed without endpoint disclosure", async () => {
  const client = readClient({
    chainId: 1,
    rpcUrls: ["https://private.example"],
    archiveRpcUrls: [],
  });
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) =>
    Response.json(
      JSON.parse(String(init.body)).map(({ id }: { id: number }) => ({
        id,
        jsonrpc: "2.0",
        result: "0x2105",
      })),
    ),
  );
  await expect(client.getChainId()).rejects.toThrow(
    "No verified RPC available",
  );
});
