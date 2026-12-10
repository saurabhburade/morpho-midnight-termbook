import {
  type Address,
  type Hex,
  type PublicClient,
  parseEventLogs,
  zeroAddress,
} from "viem";
import {
  CORE,
  USDC,
  WETH,
  balance,
  midnightAbi,
  position,
  productAbi,
} from "../../../packages/sdk/src/index.ts";

export async function balances(
  client: PublicClient,
  actors: Address[],
  blockNumber?: bigint,
) {
  const unique = [...new Set(actors)];
  return Promise.all(
    unique.map(async (actor) => ({
      actor,
      usdc: await balance(client, USDC, actor, blockNumber),
      weth: await balance(client, WETH, actor, blockNumber),
    })),
  );
}

export function deltas(
  before: Awaited<ReturnType<typeof balances>>,
  after: typeof before,
) {
  return after.map((row, i) => ({
    actor: row.actor,
    before: { usdc: before[i].usdc, weth: before[i].weth },
    after: { usdc: row.usdc, weth: row.weth },
    usdc: row.usdc - before[i].usdc,
    weth: row.weth - before[i].weth,
  }));
}

export async function receiptInfo(
  client: PublicClient,
  hash: Hex,
  status: "success" | "reverted" = "success",
) {
  const receipt = await client.waitForTransactionReceipt({
    hash,
    pollingInterval: 100,
  });
  if (receipt.status !== status)
    throw new Error(
      `Expected transaction ${status}, got ${receipt.status}: ${hash}`,
    );
  const [block, transaction] = await Promise.all([
    client.getBlock({ blockNumber: receipt.blockNumber }),
    client.getTransaction({ hash }),
  ]);
  return {
    receipt,
    hash,
    block: receipt.blockNumber,
    timestamp: block.timestamp,
    gasUsed: receipt.gasUsed,
    calldataBytes: (transaction.input.length - 2) / 2,
  };
}

export async function fillReport(
  client: PublicClient,
  hash: Hex,
  product: Address,
) {
  const info = await receiptInfo(client, hash);
  const log = parseEventLogs({
    abi: productAbi,
    eventName: "Filled",
    logs: info.receipt.logs.filter(
      (entry) => entry.address.toLowerCase() === product.toLowerCase(),
    ),
  })[0];
  if (!log) throw new Error("TermProduct Filled event missing");
  const event = log.args;
  const positions = await Promise.all(
    [event.maker, event.taker].map((actor) =>
      position(client, event.marketId, actor, info.block),
    ),
  );
  const take = parseEventLogs({
    abi: midnightAbi,
    eventName: "Take",
    logs: info.receipt.logs.filter(
      (entry) => entry.address.toLowerCase() === CORE.toLowerCase(),
    ),
  }).find(
    ({ args }) => args.id_ === event.marketId && args.group === event.group,
  );
  if (!take) throw new Error("Matched native Take event missing");
  return { ...info, event, positions, consumed: take.args.consumed };
}

export async function nativeInput(client: PublicClient, marketId: Hex) {
  const market = await client.readContract({
    address: CORE,
    abi: midnightAbi,
    functionName: "toMarket",
    args: [marketId],
  });
  return { market, callback: zeroAddress, data: "0x" as const };
}
