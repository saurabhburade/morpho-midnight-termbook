// Batch only reads. Wallet signatures and transactions keep their individual
// authorization flow. Deployless Multicall3 also works on isolated fork chains.
export const READ_MULTICALL = {
  deployless: true,
  batchSize: 4096,
  wait: 8,
} as const;
export const RPC_BATCH = { batchSize: 20, wait: 8 } as const;

export const RPC_READ_METHODS = new Set([
  "eth_chainId",
  "web3_clientVersion",
  "eth_call",
  "eth_blockNumber",
  "eth_getCode",
  "eth_getBalance",
  "eth_getBlockByNumber",
  "eth_getBlockByHash",
  "eth_getTransactionReceipt",
  "eth_getTransactionByHash",
  "eth_getTransactionCount",
  "eth_estimateGas",
  "eth_gasPrice",
  "eth_maxPriorityFeePerGas",
  "eth_feeHistory",
]);

export type ReadRpcCall = {
  jsonrpc: "2.0";
  id: number | string;
  method: string;
  params?: unknown[];
};
export function validateReadRpcBatch(
  value: unknown,
): asserts value is ReadRpcCall[] {
  if (
    !Array.isArray(value) ||
    !value.length ||
    value.length > 100 ||
    value.some(
      (call) =>
        call?.jsonrpc !== "2.0" ||
        (typeof call.id !== "number" && typeof call.id !== "string") ||
        !RPC_READ_METHODS.has(call.method) ||
        (call.params !== undefined && !Array.isArray(call.params)),
    )
  )
    throw new RangeError("Expected a batch of 1–100 read-only RPC requests");
}
