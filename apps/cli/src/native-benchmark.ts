import assert from "node:assert/strict";
import {
  type Address,
  type Hex,
  type PublicClient,
  createTestClient,
  createWalletClient,
  encodeAbiParameters,
  hashStruct,
  http,
  keccak256,
  parseAbi,
  parseEventLogs,
  zeroAddress,
} from "viem";
import type { HDAccount } from "viem/accounts";
import {
  CORE,
  type SignedQuote,
  midnightAbi,
  productConfig,
  previewMarketTerms,
  settle,
} from "../../../packages/sdk/src/index.ts";
import { receiptInfo } from "./commands.ts";

export const SETTER: Address = "0xb72c416382c8A6399D0765CebfB032F040B00B3c";
const setterAbi = parseAbi([
  "function setIsRootRatified(address maker, bytes32 root, bool newIsRootRatified)",
]);
const offerTypes = {
  CollateralParams: [
    { name: "token", type: "address" },
    { name: "lltv", type: "uint256" },
    { name: "liquidationCursor", type: "uint256" },
    { name: "oracle", type: "address" },
  ],
  Market: [
    { name: "chainId", type: "uint256" },
    { name: "midnight", type: "address" },
    { name: "loanToken", type: "address" },
    { name: "collateralParams", type: "CollateralParams[]" },
    { name: "maturity", type: "uint256" },
    { name: "rcfThreshold", type: "uint256" },
    { name: "enterGate", type: "address" },
    { name: "liquidatorGate", type: "address" },
  ],
  Offer: [
    { name: "market", type: "Market" },
    { name: "buy", type: "bool" },
    { name: "maker", type: "address" },
    { name: "start", type: "uint256" },
    { name: "expiry", type: "uint256" },
    { name: "tick", type: "uint256" },
    { name: "group", type: "bytes32" },
    { name: "callback", type: "address" },
    { name: "callbackData", type: "bytes" },
    { name: "receiverIfMakerIsSeller", type: "address" },
    { name: "ratifier", type: "address" },
    { name: "reduceOnly", type: "bool" },
    { name: "maxUnits", type: "uint128" },
    { name: "maxAssets", type: "uint128" },
    { name: "continuousFeeCap", type: "uint256" },
  ],
} as const;

export async function compareNative({
  rpc,
  client,
  product,
  signed,
  maker,
  taker,
  units,
  collateral,
  initialized,
}: {
  rpc: string;
  client: PublicClient;
  product: Address;
  signed: SignedQuote;
  maker: HDAccount;
  taker: HDAccount;
  units: bigint;
  collateral: bigint;
  initialized: boolean;
}) {
  const tick = BigInt(signed.quote.tick);
  const q = signed.quote;
  const makerWallet = createWalletClient({
    account: maker,
    transport: http(rpc),
  });
  const takerWallet = createWalletClient({
    account: taker,
    transport: http(rpc),
  });
  const test = createTestClient({ mode: "anvil", transport: http(rpc) });
  const core = { address: CORE, abi: midnightAbi, chain: null } as const;
  const config = productConfig(product);
  const timestamp = (await client.getBlock()).timestamp + 10n;
  const market = await client.readContract({
    ...config,
    functionName: "marketAt",
    args: [q.tradingMarketId, q.tenor, timestamp],
  });
  if (initialized) {
    await receiptInfo(
      client,
      await takerWallet.writeContract({
        ...core,
        functionName: "touchMarket",
        args: [market],
      }),
    );
  }
  const terms = await previewMarketTerms(
    client,
    product,
    q.tradingMarketId,
    q.tenor,
    timestamp,
  );
  assert.equal(terms.initialized, initialized);
  const group = await client.readContract({
    ...config,
    functionName: "quoteGroup",
    args: [
      await client.readContract({
        ...config,
        functionName: "quoteDigest",
        args: [q],
      }),
    ],
  });
  const offer = {
    market,
    buy: q.buy,
    maker: q.maker,
    start: q.start,
    expiry: q.expiry,
    tick,
    group,
    callback: zeroAddress,
    callbackData: "0x" as const,
    receiverIfMakerIsSeller: q.buy ? zeroAddress : q.maker,
    ratifier: SETTER,
    reduceOnly: false,
    maxUnits: 0n,
    maxAssets: q.maxAssets,
    continuousFeeCap: BigInt(q.continuousFeeCap),
  };
  assert.equal(offer.maker, maker.address);
  const root = hashStruct({
    data: offer,
    types: offerTypes,
    primaryType: "Offer",
  });
  const ratify = await receiptInfo(
    client,
    await makerWallet.writeContract({
      address: SETTER,
      abi: setterAbi,
      chain: null,
      functionName: "setIsRootRatified",
      args: [maker.address, root, true],
    }),
  );
  const ratifierData = encodeAbiParameters(
    [{ type: "bytes32" }, { type: "uint256" }, { type: "bytes32[]" }],
    [root, 0n, []],
  );
  const head = await test.snapshot();
  const at = (time: bigint) => test.setNextBlockTimestamp({ timestamp: time });
  const amount = settle(q.buy, q.tick, terms.settlementFee, units);
  const fillRequest = {
    units,
    assetLimit: q.buy ? amount.sellerAssets : amount.buyerAssets,
    collateralIndex: 0,
    collateralAssets: q.buy ? collateral : 0n,
  };

  await at(timestamp);
  const fill = await receiptInfo(
    client,
    await takerWallet.writeContract({
      ...config,
      chain: null,
      functionName: "fill",
      args: [q, signed.signature, fillRequest],
    }),
  );
  const nativeState = async () =>
    Promise.all([
      client.readContract({
        ...core,
        functionName: "consumed",
        args: [q.maker, group],
      }),
      client.readContract({
        ...core,
        functionName: "collateral",
        args: [terms.marketId, q.buy ? taker.address : maker.address, 0n],
      }),
      client.readContract({
        ...core,
        functionName: "credit",
        args: [terms.marketId, q.buy ? maker.address : taker.address],
      }),
      client.readContract({
        ...core,
        functionName: "debt",
        args: [terms.marketId, q.buy ? taker.address : maker.address],
      }),
    ]);
  const afterProduct = await nativeState();
  assert.equal(fill.timestamp, timestamp);
  await test.revert({ id: head });

  const seller = q.buy ? taker : maker;
  const sellerWallet = q.buy ? takerWallet : makerWallet;
  const priorCollateral = q.buy
    ? collateral
    : (units * q.collateralPerUnitWad + 10n ** 18n - 1n) / 10n ** 18n;
  await at(timestamp - 1n);
  const supplied = await receiptInfo(
    client,
    await sellerWallet.writeContract({
      ...core,
      functionName: "supplyCollateral",
      args: [market, 0n, priorCollateral, seller.address],
    }),
  );
  await at(timestamp);
  const taken = await receiptInfo(
    client,
    await takerWallet.writeContract({
      ...core,
      functionName: "take",
      args: [
        offer,
        ratifierData,
        units,
        taker.address,
        q.buy ? seller.address : zeroAddress,
        zeroAddress,
        "0x",
      ],
    }),
  );
  assert.equal(taken.timestamp, timestamp);
  assert.deepEqual(await nativeState(), afterProduct);
  const [settlement] = parseEventLogs({
    abi: midnightAbi,
    eventName: "Take",
    logs: taken.receipt.logs,
  });
  assert.equal(settlement?.args.buyerAssets, amount.buyerAssets);
  assert.equal(settlement?.args.sellerAssets, amount.sellerAssets);
  const allNativeGas = supplied.gasUsed + taken.gasUsed;
  return {
    marketId: terms.marketId,
    timestamp,
    units,
    afterProduct,
    amount,
    productFill: fill,
    nativeCollateral: supplied,
    nativeTake: taken,
    nativeRatificationSetup: ratify,
    nativeTotal: allNativeGas,
    productMinusNative: fill.gasUsed - allNativeGas,
  };
}

export function validSetterBytecode(code: Hex | undefined) {
  return (
    !!code &&
    keccak256(code) ===
      "0x31a04caac779f54e1eaeabc85855e866fb3aa818a4c923c3a38bb0b50e4b3920"
  );
}
