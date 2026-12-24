import {
  type Address,
  createTestClient,
  createWalletClient,
  erc20Abi,
  http,
  maxUint256,
  parseUnits,
  zeroAddress,
} from "viem";
import type { Book } from "../../orderbook/src/book.ts";
import {
  NO_BLUE_MARKET,
  ORACLE_PRICE_SCALE,
  type SignedQuote,
  WAD,
  ceilDiv,
  loopbackUrl,
  midnightAbi,
  oracleAbi,
  previewMarketTerms,
  productAbi,
  proposedTick,
  typedQuote,
} from "../../../packages/sdk/src/index.ts";

export async function seedForkHistory({
  rpc,
  book,
  actors,
  fund,
  endTimestamp,
  steps = 12,
}: {
  rpc: string;
  book: Book;
  actors: Address[];
  fund: (actor: Address, loan: bigint, collateral: bigint) => Promise<unknown>;
  endTimestamp: bigint;
  steps?: number;
}) {
  loopbackUrl(rpc);
  if (!Number.isInteger(steps) || steps < 2 || steps > 48)
    throw new RangeError("FORK_HISTORY_STEPS must be from 2 to 48");
  const { client, deployment } = book;
  if (
    (await client.getChainId()) !== 31337 ||
    !/anvil/i.test(await client.request({ method: "web3_clientVersion" }))
  )
    throw new Error("History seeding requires the isolated Anvil fork");
  const [bidLender, bidBorrower, askLender, askBorrower] = actors;
  if (!bidLender || !bidBorrower || !askLender || !askBorrower)
    throw new Error("History seeding requires four unlocked Anvil actors");
  const dollar = 10n ** BigInt(deployment.loanDecimals);
  const ether = 10n ** 18n;
  const test = createTestClient({ mode: "anvil", transport: http(rpc) });
  const wallet = (account: Address) =>
    createWalletClient({ account, transport: http(rpc) });
  const confirm = async (hash: `0x${string}`) => {
    const receipt = await client.waitForTransactionReceipt({
      hash,
      pollingInterval: 20,
    });
    if (receipt.status !== "success")
      throw new Error(`Seed transaction reverted: ${hash}`);
    return receipt;
  };
  for (const actor of [bidLender, askLender])
    await fund(actor, 1_000_000n * dollar, 0n);
  for (const actor of [bidBorrower, askBorrower])
    await fund(actor, 0n, 2_000n * ether);
  for (const actor of actors) {
    await confirm(
      await wallet(actor).writeContract({
        chain: null,
        address: deployment.core,
        abi: midnightAbi,
        functionName: "setIsAuthorized",
        args: [deployment.product, true, actor],
      }),
    );
    const lender = actor === bidLender || actor === askLender;
    await confirm(
      await wallet(actor).writeContract({
        chain: null,
        address: lender ? deployment.market.loanToken : deployment.wrapped,
        abi: erc20Abi,
        functionName: "approve",
        args: [
          actor === bidLender ? deployment.core : deployment.product,
          maxUint256,
        ],
      }),
    );
  }
  const collateral =
    deployment.market.collateralParams[deployment.wrappedIndex];
  const oraclePrice = await client.readContract({
    address: collateral.oracle,
    abi: oracleAbi,
    functionName: "price",
  });
  const ltv = (collateral.lltv * 3n) / 4n;
  const collateralPerUnitWad = ceilDiv(
    ORACLE_PRICE_SCALE * WAD * WAD,
    oraclePrice * ltv,
  );
  const current = (await client.getBlock()).timestamp;
  const start =
    current + 10n > endTimestamp - 4n * 3600n
      ? current + 10n
      : endTimestamp - 4n * 3600n;
  const spacing = (endTimestamp - start - 120n) / BigInt(steps - 1);
  if (spacing < 120n)
    throw new Error(
      "The fork pin is too recent for intraday history. Use FORK_SEED_HISTORY=0 to start without seeding.",
    );
  const publications = [];
  const executions = [];
  for (let step = 0; step < steps; step++) {
    const timestamp = start + BigInt(step) * spacing;
    await test.setNextBlockTimestamp({ timestamp });
    await test.mine({ blocks: 1 });
    const batch: SignedQuote[] = [];
    for (const tenor of deployment.tenors) {
      const block = await client.getBlock();
      const terms = await previewMarketTerms(
        client,
        deployment.product,
        deployment.tradingMarketId,
        tenor,
        block.timestamp,
        block.number,
      );
      for (const buy of [true, false]) {
        const maker = buy ? bidLender : askBorrower;
        const apr =
          4.5 +
          Math.sin(step / 2) * 0.7 +
          step * 0.025 +
          (buy ? 0 : 0.65) +
          tenor / 86400 / 1000;
        const quote = {
          maker,
          buy,
          tenor,
          start: timestamp,
          expiry: endTimestamp + 7n * 86400n,
          tick: proposedTick(
            parseUnits(apr.toFixed(4), 16),
            tenor,
            terms.tickSpacing,
          ),
          maxAssets: 5_000n * dollar,
          continuousFeeCap: terms.continuousFee,
          allowedTaker: zeroAddress,
          tradingMarketId: deployment.tradingMarketId,
          policyHash: deployment.policyHash,
          salt: `0x${BigInt(1 + publications.length)
            .toString(16)
            .padStart(64, "0")}` as `0x${string}`,
          collateralPerUnitWad: buy ? 0n : collateralPerUnitWad,
          maxCollateral: buy ? 0n : 50n * ether,
          revolving: false,
          lockCollateral: false,
          blueMarketId: NO_BLUE_MARKET,
        };
        const signature = await wallet(maker).signTypedData(
          typedQuote(deployment.chainId, deployment.product, quote),
        );
        const signed = { quote, signature };
        const result = await book.publish(signed);
        publications.push({ id: result.id, timestamp, tenor, buy });
        batch.push(signed);
      }
    }
    for (let part = 0; part < 2; part++) {
      await test.setNextBlockTimestamp({
        timestamp: timestamp + 30n + BigInt(part) * 30n,
      });
      await test.mine({ blocks: 1 });
      for (const { quote, signature } of batch) {
        const units = BigInt(part === 0 ? 100 + (step % 4) * 50 : 50) * dollar;
        const receipt = await confirm(
          await wallet(quote.buy ? bidBorrower : askLender).writeContract({
            chain: null,
            address: deployment.product,
            abi: productAbi,
            functionName: "fill",
            gas: 1_500_000n,
            args: [
              quote,
              signature,
              {
                units,
                assetLimit: quote.buy ? 1n : units * 2n,
                collateralIndex: quote.buy ? deployment.wrappedIndex : 0,
                collateralAssets: quote.buy
                  ? ceilDiv(units * collateralPerUnitWad, WAD)
                  : 0n,
              },
            ],
          }),
        );
        const block = await client.getBlock({
          blockNumber: receipt.blockNumber,
        });
        executions.push({
          transactionHash: receipt.transactionHash,
          blockNumber: receipt.blockNumber,
          timestamp: block.timestamp,
          tenor: quote.tenor,
          buy: quote.buy,
          units,
        });
      }
    }
    console.log(
      `Seeded history ${step + 1}/${steps}: ${deployment.tenors.length * 2} quotes with two partial fills each`,
    );
  }
  return {
    chainId: deployment.chainId,
    product: deployment.product,
    quoteCount: publications.length,
    fillCount: executions.length,
    publications,
    executions,
  };
}
