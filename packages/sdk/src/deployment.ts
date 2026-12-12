import {
  type Address,
  type Hex,
  type PublicClient,
  erc20Abi,
  keccak256,
} from "viem";
import { type Network, marketId, networks, productConfig } from "./chain.ts";

export type DeploymentSelection = {
  network: Network;
  chainId: number;
  product: Address;
  template?: Hex;
  wrappedCollateral?: Address;
};

export async function readDeployment(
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

  const call = productConfig(selection.product);
  const [core, template, market, wrapped, tenors, blueFactory, blue] =
    await Promise.all([
      client.readContract({ ...call, functionName: "core" }),
      client.readContract({ ...call, functionName: "templateCommitment" }),
      client.readContract({ ...call, functionName: "canonicalMarket" }),
      client.readContract({ ...call, functionName: "weth" }),
      client.readContract({ ...call, functionName: "tenors" }),
      client.readContract({ ...call, functionName: "blueFactory" }),
      client.readContract({ ...call, functionName: "blue" }),
    ]);
  if (
    core.toLowerCase() !== pin.core.toLowerCase() ||
    market.midnight !== core ||
    market.chainId !== BigInt(pin.chainId) ||
    template !== (selection.template ?? pin.templateId) ||
    marketId(market) !== template ||
    wrapped.toLowerCase() !==
      (selection.wrappedCollateral ?? pin.wrappedCollateral).toLowerCase() ||
    blueFactory !== pin.blueFactory ||
    blue !== pin.blue
  ) {
    throw new Error(
      "Product does not match the configured Midnight deployment and template",
    );
  }
  const [code, factoryCode] = await Promise.all([
    client.getCode({ address: core }),
    client.getCode({ address: blueFactory }),
  ]);
  if (!code || keccak256(code) !== pin.coreCodeHash)
    throw new Error("Unexpected Midnight core bytecode");
  if (!factoryCode || keccak256(factoryCode) !== pin.blueFactoryCodeHash)
    throw new Error("Unexpected Midnight Blue callback factory bytecode");
  const wrappedIndex = market.collateralParams.findIndex(
    ({ token }) => token === wrapped,
  );
  if (wrappedIndex < 0)
    throw new Error(
      "Configured wrapped collateral is absent from the template",
    );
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
    chainId,
    core,
    blueFactory,
    blue,
    template,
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
