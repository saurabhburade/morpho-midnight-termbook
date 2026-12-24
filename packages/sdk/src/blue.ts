import {
  type Address,
  type Hex,
  type PublicClient,
  encodeAbiParameters,
  keccak256,
  parseAbi,
  parseAbiParameters,
} from "viem";

export const blueFactoryAbi = parseAbi([
  "function callbackOf(address owner, bytes32 salt) view returns (address)",
  "function createBlueBuyCallback(address owner, bytes32 salt) returns (address)",
]);

export const blueAbi = parseAbi([
  "struct BlueMarketParams { address loanToken; address collateralToken; address oracle; address irm; uint256 lltv; }",
  "function idToMarketParams(bytes32 id) view returns (BlueMarketParams)",
  "function position(bytes32 id, address owner) view returns (uint256 supplyShares, uint128 borrowShares, uint128 collateral)",
  "function supply(BlueMarketParams params, uint256 assets, uint256 shares, address onBehalf, bytes data) returns (uint256, uint256)",
  "function withdraw(BlueMarketParams params, uint256 assets, uint256 shares, address onBehalf, address receiver) returns (uint256, uint256)",
]);

const paramsType = parseAbiParameters(
  "(address loanToken, address collateralToken, address oracle, address irm, uint256 lltv)",
);

export async function readBlueMarket(
  client: PublicClient,
  blue: Address,
  id: Hex,
  loanToken?: Address,
  blockNumber?: bigint,
) {
  const params = await client.readContract({
    address: blue,
    abi: blueAbi,
    functionName: "idToMarketParams",
    args: [id],
    blockNumber,
  });
  if (
    (loanToken !== undefined && params.loanToken !== loanToken) ||
    keccak256(encodeAbiParameters(paramsType, [params])) !== id
  )
    throw new Error(
      "Choose an existing Morpho Blue market with the same loan token",
    );
  return params;
}
