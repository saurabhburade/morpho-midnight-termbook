import { createPublicClient, custom, http, type PublicClient } from "viem";
import { READ_MULTICALL, RPC_BATCH, RPC_READ_METHODS } from "./rpc-batch.ts";

type Request = { method: string; params?: unknown[] };
function historical({ method, params = [] }: Request) {
  if (method === "eth_getLogs" || method === "eth_getBlockByHash") return true;
  const block = method === "eth_getBlockByNumber" ? params[0] : params[1];
  return typeof block === "string" && /^0x[0-9a-f]+$/i.test(block);
}

export function readClient({
  chainId,
  rpcUrls,
  archiveRpcUrls,
}: {
  chainId: number;
  rpcUrls: string[];
  archiveRpcUrls: string[];
}): PublicClient {
  const endpoints = new Map(
    [...new Set([...rpcUrls, ...archiveRpcUrls])].map((url) => {
      const transport = http(url, {
        batch: RPC_BATCH,
        retryCount: 0,
        timeout: 8000,
      })({});
      const request = transport.request as (call: Request) => Promise<unknown>;
      let checking: Promise<boolean> | undefined;
      return [
        url,
        async (call: Request) => {
          // Share concurrent probes, never a result from a previous batch.
          checking ??= request({ method: "eth_chainId" })
            .then((value) => BigInt(String(value)) === BigInt(chainId))
            .finally(() => {
              checking = undefined;
            });
          if (!(await checking)) throw new Error("RPC chain mismatch");
          return call.method === "eth_chainId"
            ? `0x${chainId.toString(16)}`
            : request(call);
        },
      ] as const;
    }),
  );
  return createPublicClient({
    batch: { multicall: READ_MULTICALL },
    transport: custom(
      {
        async request(call: Request) {
          if (
            call.method !== "eth_getLogs" &&
            !RPC_READ_METHODS.has(call.method)
          )
            throw new Error("Read-only RPC");
          const order = historical(call)
            ? [...archiveRpcUrls, ...rpcUrls]
            : [...rpcUrls, ...archiveRpcUrls];
          for (const url of new Set(order)) {
            try {
              const result = await endpoints.get(url)?.(call);
              // A pending receipt is a successful null response. Viem polls it on the next block.
              if (
                result != null ||
                (result === null && call.method === "eth_getTransactionReceipt")
              )
                return result;
            } catch (error) {
              if (
                error instanceof Error &&
                (("code" in error && error.code === 3) ||
                  /execution reverted/i.test(error.message))
              )
                throw new Error("Contract execution reverted");
            }
          }
          throw new Error(`No verified RPC available for chain ${chainId}`);
        },
      },
      { retryCount: 0 },
    ),
  });
}
