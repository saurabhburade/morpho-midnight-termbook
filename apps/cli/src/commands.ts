import {
  type Address,
  type Hex,
  type PublicClient,
  parseEventLogs,
  zeroAddress,
} from "viem";
import {
  CORE,
  type Deployment,
  balance,
  midnightAbi,
  position,
  productAbi,
} from "../../../packages/sdk/src/index.ts";

export async function balances(
  client: PublicClient,
  actors: Address[],
  deployment: Deployment,
  blockNumber?: bigint,
) {
  const tokens = [
    ...new Set([
      deployment.market.loanToken,
      ...deployment.market.collateralParams.map(({ token }) => token),
    ]),
  ];
  return Promise.all(
    [...new Set(actors)].map(async (actor) => ({
      actor,
      assets: Object.fromEntries(
        await Promise.all(
          tokens.map(
            async (token) =>
              [
                token,
                await balance(client, token, actor, blockNumber),
              ] as const,
          ),
        ),
      ),
    })),
  );
}

export function deltas(
  before: Awaited<ReturnType<typeof balances>>,
  after: typeof before,
  deployment: Deployment,
) {
  const legacy = (assets: Record<string, bigint>) => ({
    ...(deployment.loanSymbol === "USDC"
      ? { usdc: assets[deployment.market.loanToken] }
      : {}),
    collateral: assets[deployment.wrapped],
    ...(deployment.collateralSymbol === "WETH"
      ? { weth: assets[deployment.wrapped] }
      : {}),
  });
  return after.map((row, i) => {
    const prior = before[i].assets;
    const assets = Object.fromEntries(
      Object.entries(row.assets).map(([token, amount]) => [
        token,
        amount - prior[token],
      ]),
    );
    return {
      actor: row.actor,
      before: { ...legacy(prior), assets: prior },
      after: { ...legacy(row.assets), assets: row.assets },
      ...legacy(assets),
      assets,
    };
  });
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
  core = CORE,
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
      position(client, event.marketId, actor, info.block, core),
    ),
  );
  const take = parseEventLogs({
    abi: midnightAbi,
    eventName: "Take",
    logs: info.receipt.logs.filter(
      (entry) => entry.address.toLowerCase() === core.toLowerCase(),
    ),
  }).find(
    ({ args }) => args.id_ === event.marketId && args.group === event.group,
  );
  if (!take) throw new Error("Matched native Take event missing");
  return { ...info, event, positions, consumed: take.args.consumed };
}

export async function nativeInput(
  client: PublicClient,
  marketId: Hex,
  core = CORE,
) {
  const market = await client.readContract({
    address: core,
    abi: midnightAbi,
    functionName: "toMarket",
    args: [marketId],
  });
  return { market, callback: zeroAddress, data: "0x" as const };
}
