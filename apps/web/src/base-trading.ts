import {
  type Address,
  type Hex,
  type PublicClient,
  keccak256,
  zeroAddress,
  hashTypedData,
} from "viem";
import chains from "../../../packages/sdk/chains.json" with { type: "json" };
import { marketId, networks } from "../../../packages/sdk/src/chain.ts";
import {
  address,
  BASE_TICK_PRODUCT,
  POLICY_HASH,
} from "../../../packages/sdk/src/quote.ts";
import { readClient } from "../../../packages/sdk/src/read-client.ts";
import type { Deployment } from "./market";
import { configuredMarkets, compatibleBook } from "./market-catalog";
import type { WalletSession } from "./wallet-config";

const pin = chains.find((chain) => chain.chainId === 8453)?.product;
export const baseProduct = pin?.address ? address(pin.address) : zeroAddress;
export function canTrade(d: Deployment) {
  if (d.chainId === 31337 || d.chainId === 31338) return true;
  return (
    d.chainId === 8453 &&
    d.network === "base" &&
    baseProduct !== zeroAddress &&
    d.product === baseProduct &&
    !!d.supportsExactApr === (baseProduct !== BASE_TICK_PRODUCT) &&
    d.core.toLowerCase() === networks.base.core.toLowerCase() &&
    d.policyHash === POLICY_HASH &&
    d.blueMarketId === d.tradingMarketId &&
    d.id === "base-" + d.tradingMarketId &&
    d.tenors.join(",") === "2592000,7776000,15552000" &&
    configuredMarkets(8453).some(
      (m) =>
        compatibleBook(m, d) &&
        m.loan.symbol === d.loanSymbol &&
        m.collateral.symbol === d.collateralSymbol,
    )
  );
}
export function compatiblePosition(
  d: Deployment,
  id: string,
  maturity: number,
) {
  if (
    !canTrade(d) ||
    d.chainId !== 8453 ||
    !d.oracle ||
    !d.lltv ||
    !Number.isSafeInteger(maturity) ||
    maturity <= 0
  )
    return false;
  return (
    marketId({
      chainId: 8453n,
      midnight: d.core,
      loanToken: d.loanToken,
      collateralParams: [
        {
          token: d.wrappedCollateral,
          oracle: d.oracle,
          lltv: BigInt(d.lltv),
          liquidationCursor: 300000000000000000n,
        },
      ],
      maturity: BigInt(maturity),
      rcfThreshold: 0n,
      enterGate: zeroAddress,
      liquidatorGate: zeroAddress,
    }) === id.toLowerCase()
  );
}
export function baseReader() {
  return readClient({
    chainId: 8453,
    rpcUrls: ["https://mainnet.base.org", "https://base-rpc.publicnode.com"],
    archiveRpcUrls: [],
  });
}
export async function verifyBase(reader: PublicClient) {
  const [code, block] = await Promise.all([
    reader.getCode({ address: baseProduct }),
    reader.getBlock(),
  ]);
  if (
    !code ||
    !pin?.fromBlock ||
    keccak256(code) !== pin.runtimeHash ||
    block.number < BigInt(pin.fromBlock) ||
    Math.abs(Date.now() / 1000 - Number(block.timestamp)) > 90
  )
    throw new Error("Base product code or latest block could not be verified.");
}
export async function checkSession({ provider, account }: WalletSession) {
  const [chain, accounts] = await Promise.all([
    provider.request({ method: "eth_chainId" }),
    provider.request({ method: "eth_accounts" }),
  ]);
  if (
    Number(chain) !== 8453 ||
    accounts[0]?.toLowerCase() !== account.toLowerCase()
  )
    throw new Error(
      "Select Base and the reviewed account in your wallet, then retry.",
    );
}
export function guardedProvider(
  session: WalletSession,
  reader: PublicClient,
  targets: Address[],
  expectedDigest: () => Hex | undefined,
) {
  const { account, provider } = session;
  return {
    async request(call: { method: string; params?: unknown[] }) {
      const [first, second] = call.params ?? [];
      if (call.method === "eth_chainId")
        return provider.request({ method: "eth_chainId" });
      await checkSession(session);
      await verifyBase(reader);
      if (call.method === "eth_sendTransaction") {
        const tx = first as {
          from: Address;
          to: Address;
          data: Hex;
          value?: Hex;
          chainId?: Hex;
        };
        if (
          tx.from.toLowerCase() !== account.toLowerCase() ||
          !targets.some((t) => t.toLowerCase() === tx.to?.toLowerCase()) ||
          !tx.data ||
          BigInt(tx.value ?? 0) !== 0n ||
          (tx.chainId !== undefined && Number(tx.chainId) !== 8453)
        )
          throw new Error("Unexpected Base transaction.");
        const { data } = await reader.call({
          account,
          to: tx.to,
          data: tx.data,
          batch: false,
        });
        if (tx.data.startsWith("0x095ea7b3") && BigInt(data ?? "0") !== 1n)
          throw new Error("Token approval simulation failed.");
      } else if (call.method === "eth_signTypedData_v4") {
        if (
          String(first).toLowerCase() !== account.toLowerCase() ||
          hashTypedData(JSON.parse(String(second))) !== expectedDigest()
        )
          throw new Error("Unexpected typed quote.");
      } else throw new Error("Unexpected wallet method.");
      await checkSession(session);
      return provider.request(call as Parameters<typeof provider.request>[0]);
    },
  };
}
