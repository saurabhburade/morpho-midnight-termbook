import {
  type Address,
  type Hex,
  type PublicClient,
  createPublicClient,
  decodeFunctionResult,
  encodeAbiParameters,
  encodeFunctionData,
  http,
  keccak256,
  concatHex,
  erc20Abi,
  zeroHash,
} from "viem";
import base from "../../../fixtures/base.json" with { type: "json" };
import pinned from "../../../fixtures/ethereum.json" with { type: "json" };
import { midnightAbi, productAbi } from "./abi.generated.ts";
import { address, fixedHex, json } from "./quote.ts";
import { READ_MULTICALL, RPC_BATCH } from "./rpc-batch.ts";

export const fixture = pinned;
export const CORE = address(pinned.core);
export const TEMPLATE = fixedHex(pinned.templateId, 32);
export const USDC = address(pinned.market.loanToken);
export const WETH = address(pinned.market.collateralParams[1].token);
export const networks = {
  ethereum: { ...pinned, wrappedCollateral: WETH },
  base,
} as const;
export type Network = keyof typeof networks;

export const ORACLE_PRICE_SCALE = 10n ** 36n;
export const oracleAbi = [
  {
    type: "function",
    name: "price",
    inputs: [],
    outputs: [{ type: "uint256" }],
    stateMutability: "view",
  },
] as const;
const marketOutput = midnightAbi.find(
  (item) => item.type === "function" && item.name === "toMarket",
)?.outputs;
if (!marketOutput) throw new Error("The verified Midnight ABI lacks toMarket");

export function parseMarket(value: typeof pinned.market) {
  return {
    chainId: BigInt(value.chainId),
    midnight: address(value.midnight),
    loanToken: address(value.loanToken),
    collateralParams: value.collateralParams.map((p) => ({
      token: address(p.token),
      lltv: BigInt(p.lltv),
      liquidationCursor: BigInt(p.liquidationCursor),
      oracle: address(p.oracle),
    })),
    maturity: BigInt(value.maturity),
    rcfThreshold: BigInt(value.rcfThreshold),
    enterGate: address(value.enterGate),
    liquidatorGate: address(value.liquidatorGate),
  };
}
type ParsedMarket = ReturnType<typeof parseMarket>;
export type Market = Omit<ParsedMarket, "collateralParams"> & {
  collateralParams: Readonly<ParsedMarket["collateralParams"]>;
};
export const canonical = parseMarket(pinned.market);

export function marketId(market: Market): Hex {
  const creation = concatHex([
    "0x600b380380600b5f395ff3",
    encodeAbiParameters(marketOutput ?? [], [market]),
  ]);
  return keccak256(
    concatHex(["0xff", market.midnight, zeroHash, keccak256(creation)]),
  );
}

export function clientFor(url: string): PublicClient {
  return createPublicClient({
    batch: { multicall: READ_MULTICALL },
    transport: http(url, { timeout: 30_000, retryCount: 2, batch: RPC_BATCH }),
  });
}

export async function verifyUpstream(
  url: string,
  network: Network = "ethereum",
) {
  const upstream = clientFor(url);
  const pin = networks[network];
  const core = address(pin.core);
  const template = fixedHex(pin.templateId, 32);
  const blockNumber = BigInt(pin.blockNumber);
  const [
    chainId,
    block,
    code,
    factoryCode,
    market,
    spacing,
    fee,
    authorization,
  ] = await Promise.all([
    upstream.getChainId(),
    upstream.getBlock({ blockNumber }),
    upstream.getCode({ address: core, blockNumber }),
    upstream.getCode({ address: address(pin.blueFactory), blockNumber }),
    upstream.readContract({
      address: core,
      abi: midnightAbi,
      functionName: "toMarket",
      args: [template],
      blockNumber,
    }),
    upstream.readContract({
      address: core,
      abi: midnightAbi,
      functionName: "tickSpacing",
      args: [template],
      blockNumber,
    }),
    upstream.readContract({
      address: core,
      abi: midnightAbi,
      functionName: "settlementFee",
      args: [template, 90n * 86400n],
      blockNumber,
    }),
    upstream.readContract({
      address: core,
      abi: midnightAbi,
      functionName: "isAuthorized",
      args: [core, core],
      blockNumber,
    }),
  ]);
  if (
    chainId !== pin.chainId ||
    block.hash !== pin.blockHash ||
    block.timestamp !== BigInt(pin.blockTimestamp)
  ) {
    throw new Error(
      "Upstream chain ID, block hash or timestamp differs from the pinned network fixture",
    );
  }
  if (!code || keccak256(code) !== pin.coreCodeHash)
    throw new Error("Pinned Midnight runtime code hash mismatch");
  if (!factoryCode || keccak256(factoryCode) !== pin.blueFactoryCodeHash)
    throw new Error("Pinned Midnight Blue callback factory code hash mismatch");
  if (
    marketId(market) !== template ||
    json(market) !== json(parseMarket(pin.market)) ||
    spacing === 0 ||
    fee < 0n ||
    typeof authorization !== "boolean"
  ) {
    throw new Error("Pinned Midnight Market or ABI probe mismatch");
  }
  return {
    chainId,
    blockNumber,
    blockHash: block.hash,
    timestamp: block.timestamp,
    codeHash: keccak256(code),
    templateId: template,
    spacing,
  };
}

export async function balance(
  client: PublicClient,
  token: Address,
  owner: Address,
  blockNumber?: bigint,
) {
  return client.readContract({
    address: token,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [owner],
    blockNumber,
  });
}

export async function allowance(
  client: PublicClient,
  token: Address,
  owner: Address,
  spender: Address,
  blockNumber?: bigint,
) {
  return client.readContract({
    address: token,
    abi: erc20Abi,
    functionName: "allowance",
    args: [owner, spender],
    blockNumber,
  });
}

export async function position(
  client: PublicClient,
  id: Hex,
  user: Address,
  blockNumber?: bigint,
  core = CORE,
) {
  const common = { address: core, abi: midnightAbi, blockNumber } as const;
  const market = await client.readContract({
    ...common,
    functionName: "toMarket",
    args: [id],
  });
  const [raw, adjusted, healthy, liquidity, collateral] = await Promise.all([
    client.readContract({
      ...common,
      functionName: "position",
      args: [id, user],
    }),
    client.readContract({
      ...common,
      functionName: "updatePositionView",
      args: [market, id, user],
    }),
    client.readContract({
      ...common,
      functionName: "isHealthy",
      args: [market, id, user],
    }),
    client.readContract({
      ...common,
      functionName: "withdrawable",
      args: [id],
    }),
    Promise.all(
      market.collateralParams.map((p, index) =>
        client
          .readContract({
            ...common,
            functionName: "collateral",
            args: [id, user, BigInt(index)],
          })
          .then((assets) => ({ token: p.token, assets })),
      ),
    ),
  ]);
  return {
    market,
    id,
    user,
    rawCredit: raw[0],
    pendingFee: adjusted[1],
    credit: adjusted[0],
    debt: raw[4],
    healthy,
    collateral,
    withdrawable: liquidity,
    // biome-ignore lint/complexity/useMathMinMax: Math.min does not accept bigint.
    redeemable: adjusted[0] < liquidity ? adjusted[0] : liquidity,
  };
}

export function loopbackUrl(input: string) {
  const url = new URL(input);
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password
  ) {
    throw new Error("Write RPC must be a loopback HTTP Anvil endpoint");
  }
  return url.toString();
}

export function productConfig(product: Address) {
  return { address: product, abi: productAbi } as const;
}

export async function previewMarketTerms(
  client: PublicClient,
  product: Address,
  tradingMarketId: Hex,
  tenor: number,
  executionTimestamp: bigint,
  blockNumber?: bigint,
) {
  const { result } = await client.simulateContract({
    ...productConfig(product),
    functionName: "marketTerms",
    args: [tradingMarketId, tenor, executionTimestamp],
    blockNumber,
  });
  return result;
}

export function encodeMarketRead() {
  return encodeFunctionData({
    abi: midnightAbi,
    functionName: "toMarket",
    args: [TEMPLATE],
  });
}

export function decodeMarketRead(data: Hex) {
  return decodeFunctionResult({
    abi: midnightAbi,
    functionName: "toMarket",
    data,
  });
}
