import { afterEach, expect, test, vi } from "vitest";
import {
  createPublicClient,
  custom,
  encodeFunctionData,
  encodeFunctionResult,
  erc20Abi,
  multicall3Abi,
  parseAbi,
  type Address,
} from "viem";
import { clientFor } from "./chain.ts";
import { READ_MULTICALL, validateReadRpcBatch } from "./rpc-batch.ts";

const address = (n: number) =>
  `0x${n.toString(16).padStart(40, "0")}` as Address;
const result = (values: (bigint | null)[]) =>
  encodeFunctionResult({
    abi: multicall3Abi,
    functionName: "aggregate3",
    result: values.map((value) => ({
      success: value !== null,
      returnData:
        value === null
          ? "0x"
          : encodeFunctionResult({
              abi: erc20Abi,
              functionName: "balanceOf",
              result: value,
            }),
    })),
  });
afterEach(() => vi.unstubAllGlobals());

test("parallel contract reads use one Multicall3 request and decode individual results", async () => {
  const request = vi.fn(async () => result([10n, 20n, 30n]));
  const client = createPublicClient({
    batch: { multicall: READ_MULTICALL },
    transport: custom({ request }),
  });
  const values = await Promise.all(
    [1, 2, 3].map((n) =>
      client.readContract({
        address: address(n),
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [address(4)],
      }),
    ),
  );
  expect(values).toEqual([10n, 20n, 30n]);
  expect(request).toHaveBeenCalledTimes(1);
});

test("Multicall keeps snapshot blocks isolated and preserves per-call failures", async () => {
  const request = vi.fn(async ({ params }: { params: unknown[] }) =>
    params[1] === "0xa" ? result([10n, null]) : result([30n]),
  );
  const client = createPublicClient({
    batch: { multicall: READ_MULTICALL },
    transport: custom({ request }),
  });
  const values = await Promise.allSettled(
    [10n, 10n, 11n].map((blockNumber, index) =>
      client.readContract({
        address: address(index + 1),
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [address(4)],
        blockNumber,
      }),
    ),
  );
  expect(values[0]).toMatchObject({ status: "fulfilled", value: 10n });
  expect(values[1].status).toBe("rejected");
  expect(values[2]).toMatchObject({ status: "fulfilled", value: 30n });
  expect(request).toHaveBeenCalledTimes(2);
});

test("state-changing simulations stay outside read multicalls", async () => {
  const abi = parseAbi(["function mutate() returns (uint256)"]);
  const data = encodeFunctionData({ abi, functionName: "mutate" });
  const request = vi.fn(async ({ params }: { params: { data: string }[] }) =>
    params[0].data === data
      ? encodeFunctionResult({ abi, functionName: "mutate", result: 7n })
      : result([8n]),
  );
  const client = createPublicClient({
    batch: { multicall: READ_MULTICALL },
    transport: custom({ request }),
  });
  const [simulation, balance] = await Promise.all([
    client.simulateContract({
      address: address(1),
      abi,
      functionName: "mutate",
    }),
    client.readContract({
      address: address(2),
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [address(4)],
    }),
  ]);
  expect(simulation.result).toBe(7n);
  expect(balance).toBe(8n);
  expect(request).toHaveBeenCalledTimes(2);
});

test("non-contract RPC reads share one HTTP batch and are matched by response ID", async () => {
  const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const calls = JSON.parse(String(init?.body)) as {
      id: number;
      method: string;
    }[];
    return Response.json(
      calls.toReversed().map((call) => ({
        jsonrpc: "2.0",
        id: call.id,
        result:
          call.method === "eth_chainId"
            ? "0x7a69"
            : call.method === "eth_blockNumber"
              ? "0x64"
              : "0x12",
      })),
    );
  });
  vi.stubGlobal("fetch", fetcher);
  const client = clientFor("http://rpc-batch.test");
  const values = await Promise.all([
    client.getChainId(),
    client.getBlockNumber(),
    client.getBalance({ address: address(1) }),
  ]);
  expect(values).toEqual([31337, 100n, 18n]);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toHaveLength(3);
});

test("RPC batches reject wallet actions, invalid items and excessive sizes", () => {
  const read = { jsonrpc: "2.0", id: 1, method: "eth_chainId" };
  expect(() => validateReadRpcBatch([read])).not.toThrow();
  for (const payload of [
    [],
    [null],
    [{ ...read, params: {} }],
    Array(101).fill(read),
    ...[
      "eth_sendTransaction",
      "eth_sendRawTransaction",
      "eth_signTypedData_v4",
      "eth_requestAccounts",
    ].map((method) => [read, { ...read, method }]),
  ])
    expect(() => validateReadRpcBatch(payload)).toThrow("read-only RPC");
});
