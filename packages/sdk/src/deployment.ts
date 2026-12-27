import {
  type Address,
  type Hex,
  type PublicClient,
  erc20Abi,
  keccak256,
  zeroAddress,
} from "viem";
import { readBlueMarket } from "./blue.ts";
import {
  BASE_TICK_PRODUCT,
  POLICY_HASH,
  fixedHex,
  usesExactApr,
} from "./quote.ts";
import { type Network, marketId, networks, productConfig } from "./chain.ts";

export type DeploymentSelection = {
  network: Network;
  chainId: number;
  product: Address;

  tradingMarketId?: Hex;
};

export async function readProduct(
  client: PublicClient,
  selection: DeploymentSelection,
) {
  const pin = networks[selection.network];
  const chainId = await client.getChainId();
  if (chainId !== selection.chainId) {
    throw new Error(
      `Expected signing chain ${selection.chainId}, RPC returned ${chainId}`,
    );
  }

  const local = selection.network === "ethereum" ? 31337 : 31338;
  if (chainId !== pin.chainId && chainId !== local)
    throw new Error("Network and signing chain mismatch");
  const call = productConfig(selection.product);

  const [core, tenors, blueFactory, blue, policyHash] = await Promise.all([
    client.readContract({ ...call, functionName: "core" }),
    client.readContract({ ...call, functionName: "tenors" }),
    client.readContract({ ...call, functionName: "blueFactory" }),
    client.readContract({ ...call, functionName: "blue" }),
    client.readContract({ ...call, functionName: "POLICY_HASH" }),
  ]);
  if (
    core.toLowerCase() !== pin.core.toLowerCase() ||
    blueFactory !== pin.blueFactory ||
    blue !== pin.blue ||
    policyHash !== POLICY_HASH ||
    !tenors.length
  )
    throw new Error("Unexpected Midnight deployment or product policy");
  const [code, factoryCode] = await Promise.all([
    client.getCode({ address: core }),
    client.getCode({ address: blueFactory }),
  ]);
  if (!code || keccak256(code) !== pin.coreCodeHash)
    throw new Error("Unexpected Midnight core bytecode");
  if (!factoryCode || keccak256(factoryCode) !== pin.blueFactoryCodeHash)
    throw new Error("Unexpected Midnight Blue callback factory bytecode");
  return { core, chainId, tenors, blueFactory, blue, policyHash };
}

export async function readDeployment(
  client: PublicClient,
  selection: DeploymentSelection,
) {
  const { core, chainId, tenors, blueFactory, blue, policyHash } =
    await readProduct(client, selection);
  const call = productConfig(selection.product);
  const tradingMarketId = fixedHex(selection.tradingMarketId, 32);
  // Only the new Base product has this selector. RPC errors must stop signing.
  const supportsExactApr =
    chainId === 8453 &&
    selection.product.toLowerCase() !== BASE_TICK_PRODUCT.toLowerCase()
      ? await client.readContract({ ...call, functionName: "supportsExactApr" })
      : usesExactApr(chainId);
  const params = await readBlueMarket(client, blue, tradingMarketId);
  const wrapped = params.collateralToken;
  const market = await client.readContract({
    ...call,
    functionName: "marketAt",
    args: [tradingMarketId, tenors[0], 0n],
  });
  const expected = {
    chainId: BigInt(chainId),
    midnight: core,
    loanToken: params.loanToken,
    collateralParams: [
      {
        token: wrapped,
        lltv: params.lltv,
        liquidationCursor: 300000000000000000n,
        oracle: params.oracle,
      },
    ],
    maturity: BigInt(tenors[0]),
    rcfThreshold: 0n,
    enterGate: zeroAddress,
    liquidatorGate: zeroAddress,
  };
  if (
    !params.lltv ||
    params.lltv >= 10n ** 18n ||
    params.oracle === zeroAddress ||
    wrapped === zeroAddress ||
    params.loanToken === zeroAddress ||
    marketId(market) !== marketId(expected)
  )
    throw new Error("Product changed the Blue market or risk policy");
  const wrappedIndex = market.collateralParams.findIndex(
    ({ token }) => token === wrapped,
  );
  if (wrappedIndex < 0)
    throw new Error("Blue collateral missing from derived market");
  const loan = { address: market.loanToken, abi: erc20Abi } as const;
  const [loanSymbol, loanDecimals, collateralSymbol, collateralDecimals] =
    await Promise.all([
      client.readContract({ ...loan, functionName: "symbol" }),
      client.readContract({ ...loan, functionName: "decimals" }),
      client.readContract({
        address: wrapped,
        abi: erc20Abi,
        functionName: "symbol",
      }),
      client.readContract({
        address: wrapped,
        abi: erc20Abi,
        functionName: "decimals",
      }),
    ]);
  return {
    network: selection.network,
    product: selection.product,
    supportsExactApr,
    chainId,
    core,
    blueFactory,
    blue,
    tradingMarketId,
    policyHash,
    market,
    wrapped,
    wrappedIndex,
    tenors,
    loanSymbol,
    loanDecimals,
    collateralSymbol,
    collateralDecimals,
  };
}

export type Deployment = Awaited<ReturnType<typeof readDeployment>>;
