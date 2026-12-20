import {
  type Address,
  type Hex,
  createPublicClient,
  createWalletClient,
  custom,
  defineChain,
  erc20Abi,
  parseEventLogs,
  toHex,
  zeroAddress,
} from "viem";
import {
  midnightAbi,
  productAbi,
} from "../../../packages/sdk/src/abi.generated.ts";
import {
  blueAbi,
  blueFactoryAbi,
  readBlueMarket,
} from "../../../packages/sdk/src/blue.ts";
import {
  position,
  previewMarketTerms,
  productConfig,
} from "../../../packages/sdk/src/chain.ts";
import { readDeployment } from "../../../packages/sdk/src/deployment.ts";
import { proposedTick } from "../../../packages/sdk/src/math.ts";
import {
  CANCELLATION,
  NO_BLUE_MARKET,
  type Quote,
  digestQuote,
  fixedHex,
  parseSignedQuote,
  typedQuote,
  uint,
} from "../../../packages/sdk/src/quote.ts";
import {
  type Deployment,
  type QuoteInput,
  amount,
  networkName,
  request,
} from "./market";

import {
  ReceiptError,
  type CompletedTransactionStep,
  type TransactionProgress,
} from "./transaction";
import type { WalletSession } from "./wallet-config";

async function context(
  deployment: Deployment,
  { account, provider: source }: WalletSession,
  writing: boolean,
  step?: TransactionProgress,
) {
  if (writing && deployment.chainId !== 31337 && deployment.chainId !== 31338)
    throw new Error(
      "Wallet transactions are available on the local Anvil fork.",
    );
  const chain = defineChain({
    id: deployment.chainId,
    name: networkName(deployment.network),
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: ["http://127.0.0.1:8545"] } },
  });
  const transport = custom(source);
  const reader = createPublicClient({ chain, transport });
  if ((await reader.getChainId()) !== chain.id) {
    if (!writing)
      throw new Error(
        `Switch your wallet to chain ${chain.id} to read this position.`,
      );
    await source.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: toHex(chain.id) }],
    });
  }
  if (writing) {
    const version = await reader.request({ method: "web3_clientVersion" });
    if (!version.toLowerCase().includes("anvil"))
      throw new Error("Connect your wallet to a local Anvil fork to transact.");
  }
  const verified = await readDeployment(reader, deployment);
  if (
    verified.market.loanToken !== deployment.loanToken ||
    verified.loanDecimals !== deployment.loanDecimals ||
    verified.collateralDecimals !== deployment.collateralDecimals
  )
    throw new Error(
      "Market token metadata changed. Refresh before continuing.",
    );
  const wallet = createWalletClient({ account, chain, transport });
  const completedSteps: CompletedTransactionStep[] = [];
  const confirm = async (hash: Hex, stepLabel?: string) => {
    step?.({
      phase: "confirming",
      detail: "The transaction was submitted. Waiting for the network receipt.",
      hash,
      stepLabel,
      completedSteps: [...completedSteps],
    });
    const receipt = await reader
      .waitForTransactionReceipt({
        hash,
        pollingInterval: 400,
        timeout: 90_000,
      })
      .catch(() => {
        throw new ReceiptError(hash, false, stepLabel);
      });
    if (receipt.status !== "success")
      throw new ReceiptError(receipt.transactionHash, true, stepLabel);
    if (stepLabel) {
      completedSteps.push({ label: stepLabel, hash: receipt.transactionHash });
      step?.({
        phase: "preparing",
        detail: "Checking the next transaction step.",
        completedSteps: [...completedSteps],
      });
    }
    return receipt;
  };
  const approve = async (token: Address, spender: Address, needed: bigint) => {
    const call = { address: token, abi: erc20Abi } as const;
    const collateral =
      token === verified.wrapped && spender === verified.product;
    const walletBid =
      token === verified.market.loanToken && spender === verified.core;
    // Spend only the incremental amount. Keep the unused budgets of all open
    // maker orders approved when this same wallet takes a quote or repays.
    const reserve =
      collateral || walletBid
        ? uint(
            (
              await request<{ reserved: string }>(
                `/reserved?deployment=${encodeURIComponent(deployment.id)}&wallet=${account}&side=${collateral ? "ask" : "bid"}`,
              )
            ).reserved,
            256,
          )
        : 0n;
    const required = uint(needed + reserve, 256);
    const allowance = await reader.readContract({
      ...call,
      functionName: "allowance",
      args: [account, spender],
    });
    if (allowance < required) {
      const stepLabel = `${token.toLowerCase() === verified.wrapped.toLowerCase() ? deployment.collateralSymbol : deployment.loanSymbol} approval`;
      step?.({
        phase: "approving",
        detail: reserve
          ? "Approve this action plus the remaining budgets of open quotes."
          : "Approve token spending for this action.",
        stepLabel,
      });
      await confirm(
        await wallet.writeContract({
          ...call,
          functionName: "approve",
          args: [spender, required],
        }),
        stepLabel,
      );
    }
  };
  const midnight = { address: verified.core, abi: midnightAbi } as const;
  const authorize = async () => {
    const enabled = await reader.readContract({
      ...midnight,
      functionName: "isAuthorized",
      args: [account, verified.product],
    });
    if (!enabled) {
      step?.({
        phase: "approving",
        detail: "Authorize TermProduct to settle on Midnight.",
        stepLabel: "Midnight authorization",
      });
      await confirm(
        await wallet.writeContract({
          ...midnight,
          functionName: "setIsAuthorized",
          args: [verified.product, true, account],
        }),
        "Midnight authorization",
      );
    }
  };
  return { reader, wallet, verified, confirm, approve, authorize, midnight };
}

export async function publishQuote(
  deployment: Deployment,
  session: WalletSession,
  input: QuoteInput,
  step: TransactionProgress,
) {
  const { account } = session;
  const cap = uint(amount(input.cap, deployment.loanDecimals), 128);
  if (cap === 0n || cap === CANCELLATION)
    throw new Error("Enter a valid quote cap.");
  const apr = amount(input.apr, 16);
  const blueMarket =
    input.buy && input.funding === "blue"
      ? fixedHex(input.blueMarket, 32)
      : NO_BLUE_MARKET;
  if (input.funding === "blue" && blueMarket === NO_BLUE_MARKET)
    throw new Error("Enter a Morpho Blue market ID.");
  const wethCap = input.buy
    ? 0n
    : uint(amount(input.maxWeth, deployment.collateralDecimals), 128);
  const wethRate = input.buy ? 0n : uint(input.collateralPerUnitWad, 128);
  if (!input.buy && (wethCap === 0n || wethRate === 0n))
    throw new Error("Enter a valid collateral amount.");

  const { reader, wallet, verified, confirm, approve, authorize } =
    await context(deployment, session, true, step);
  const salt = input.salt;
  const params =
    blueMarket !== NO_BLUE_MARKET
      ? await readBlueMarket(
          reader,
          verified.blue,
          blueMarket,
          verified.market.loanToken,
        )
      : undefined;
  await authorize();
  if (params) {
    const factory = {
      address: verified.blueFactory,
      abi: blueFactoryAbi,
    } as const;
    const callbackFor = () =>
      reader.readContract({
        ...factory,
        functionName: "callbackOf",
        args: [account, salt],
      });
    let callback = await callbackFor();
    if (callback === zeroAddress) {
      step({
        phase: "signing",
        detail: "Create the official Morpho Blue funding callback.",
      });
      await confirm(
        await wallet.writeContract({
          ...factory,
          functionName: "createBlueBuyCallback",
          args: [account, salt],
        }),
      );
      callback = await callbackFor();
    }
    if (callback === zeroAddress)
      throw new Error("Callback registration did not complete.");
    const [shares] = await reader.readContract({
      address: verified.blue,
      abi: blueAbi,
      functionName: "position",
      args: [blueMarket, callback],
    });
    if (!shares) {
      await approve(verified.market.loanToken, verified.blue, cap);
      const supply = await reader.simulateContract({
        address: verified.blue,
        abi: blueAbi,
        account,
        functionName: "supply",
        args: [params, cap, 0n, callback, "0x"],
      });
      if (supply.result[1] === 0n)
        throw new Error("This supply would mint zero Blue shares.");
      step({
        phase: "signing",
        detail: "Supply the quote funds to Morpho Blue.",
      });
      await confirm(await wallet.writeContract(supply.request));
    }
  } else {
    await approve(
      input.buy ? verified.market.loanToken : verified.wrapped,
      input.buy ? verified.core : verified.product,
      input.buy ? cap : wethCap,
    );
  }
  const block = await reader.getBlock();
  const terms = await previewMarketTerms(
    reader,
    deployment.product,
    input.tenor,
    block.timestamp,
    block.number,
  );
  const quote: Quote = {
    maker: account,
    buy: input.buy,
    tenor: input.tenor,
    start: block.timestamp,
    expiry: block.timestamp + BigInt(input.hours * 3600),
    tick: proposedTick(apr, input.tenor, terms.tickSpacing),
    maxAssets: cap,
    continuousFeeCap: terms.continuousFee,
    allowedTaker: zeroAddress,
    templateCommitment: verified.template,
    salt,
    wethPerUnitWad: wethRate,
    maxWeth: wethCap,
    revolving: false,
    blueMarketId: blueMarket,
  };
  step({
    phase: "signing",
    detail: "Sign the quote’s EIP-712 message in your wallet.",
  });
  const signature = await wallet.signTypedData(
    typedQuote(verified.chainId, verified.product, quote),
  );
  step({
    phase: "syncing",
    detail: "Publishing the signed quote and checking for matching orders.",
  });
  return request<{ id: Hex; matching?: { hashes: Hex[]; failed: boolean } }>(
    `/quotes?deployment=${encodeURIComponent(deployment.id)}`,
    { body: { quote, signature } },
  );
}

export async function fillQuote(
  deployment: Deployment,
  session: WalletSession,
  id: Hex,
  units: bigint,
  limit: bigint,
  collateral: bigint,
  step: TransactionProgress,
) {
  const { account } = session;
  const { reader, wallet, verified, confirm, approve, authorize } =
    await context(deployment, session, true, step);
  const payload = await request<{ id: Hex; signed: unknown }>(
    `/quotes/${id}?deployment=${encodeURIComponent(deployment.id)}`,
  );
  const { quote, signature } = parseSignedQuote(payload.signed);
  if (
    payload.id !== id ||
    digestQuote(verified.chainId, verified.product, quote) !== id
  )
    throw new Error("Quote does not match the selected deployment.");
  if (quote.maker === account)
    throw new Error("Your wallet cannot fill its own quote.");
  await authorize();
  await approve(
    quote.buy ? verified.wrapped : verified.market.loanToken,
    verified.product,
    quote.buy ? collateral : limit,
  );
  step({
    phase: "preparing",
    detail: "Simulating the fill with your reviewed settlement limit.",
  });
  const { request: fill } = await reader.simulateContract({
    ...productConfig(verified.product),
    account,
    functionName: "fill",
    args: [
      quote,
      signature,
      {
        units: uint(units, 128),
        assetLimit: limit,
        collateralIndex: quote.buy ? verified.wrappedIndex : 0,
        collateralAssets: quote.buy ? uint(collateral, 128) : 0n,
      },
    ],
  });
  step({ phase: "signing", detail: "Confirm the fill in your wallet." });
  const receipt = await confirm(await wallet.writeContract(fill));
  const event = parseEventLogs({
    abi: productAbi,
    eventName: "Filled",
    logs: receipt.logs.filter(
      (log) => log.address.toLowerCase() === verified.product.toLowerCase(),
    ),
  })[0];
  return { id: event?.args.marketId, hash: receipt.transactionHash };
}

export type Position = Awaited<ReturnType<typeof position>>;

export async function readWalletFunds(
  deployment: Deployment,
  session: WalletSession,
) {
  const { reader, verified } = await context(deployment, session, false);
  const params = {
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [session.account],
  } as const;
  const [loan, collateral] = await Promise.all([
    reader.readContract({ ...params, address: verified.market.loanToken }),
    reader.readContract({ ...params, address: verified.wrapped }),
  ]);
  return { loan, collateral };
}

export async function readPosition(
  deployment: Deployment,
  session: WalletSession,
  id: Hex,
): Promise<Position> {
  const { reader, verified } = await context(deployment, session, false);
  const block = await reader.getBlockNumber();
  return position(reader, id, session.account, block, verified.core);
}

export async function closePosition(
  deployment: Deployment,
  session: WalletSession,
  id: Hex,
  operation: "repay" | "redeem" | "withdraw",
  step: TransactionProgress,
) {
  const { account } = session;
  const { reader, wallet, verified, approve, confirm, midnight } =
    await context(deployment, session, true, step);
  const current = await position(reader, id, account, undefined, verified.core);
  let hash: Hex;
  if (operation === "repay") {
    if (!current.debt)
      throw new Error("This position has no outstanding debt.");
    await approve(current.market.loanToken, verified.core, current.debt);
    const { request } = await reader.simulateContract({
      ...midnight,
      account,
      functionName: "repay",
      args: [current.market, current.debt, account, zeroAddress, "0x"],
    });
    step({ phase: "signing", detail: "Confirm repayment in your wallet." });
    hash = await wallet.writeContract(request);
  } else if (operation === "redeem") {
    if (!current.redeemable)
      throw new Error("This position has no redeemable liquidity.");
    const { request } = await reader.simulateContract({
      ...midnight,
      account,
      functionName: "withdraw",
      args: [current.market, current.redeemable, account, account],
    });
    step({ phase: "signing", detail: "Confirm redemption in your wallet." });
    hash = await wallet.writeContract(request);
  } else {
    const index = current.market.collateralParams.findIndex(
      (p) => p.token === verified.wrapped,
    );
    const assets = current.collateral[index]?.assets;
    if (current.debt || !assets)
      throw new Error("Repay your debt before releasing the collateral.");
    const { request } = await reader.simulateContract({
      ...midnight,
      account,
      functionName: "withdrawCollateral",
      args: [current.market, BigInt(index), assets, account, account],
    });
    step({
      phase: "signing",
      detail: "Confirm the collateral release in your wallet.",
    });
    hash = await wallet.writeContract(request);
  }
  return (await confirm(hash)).transactionHash;
}

export async function manageQuote(
  deployment: Deployment,
  session: WalletSession,
  id: Hex,
  operation: "cancel" | "withdraw-blue",
  step: TransactionProgress,
) {
  const { account } = session;
  const { reader, wallet, verified, confirm, midnight } = await context(
    deployment,
    session,
    true,
    step,
  );
  const { signed } = await request<{ signed: unknown }>(
    `/quotes/${id}?deployment=${encodeURIComponent(deployment.id)}`,
  );
  const { quote } = parseSignedQuote(signed);
  if (
    digestQuote(verified.chainId, verified.product, quote) !== id ||
    quote.maker !== account
  )
    throw new Error("Only the maker can manage this quote.");
  const product = productConfig(verified.product);
  const [, group, , remaining, cancelled] = await reader.readContract({
    ...product,
    functionName: "quoteStatus",
    args: [quote],
  });
  if (operation === "cancel") {
    if (cancelled || (!remaining && !quote.revolving))
      throw new Error("This quote is already closed.");
    const { request } = await reader.simulateContract({
      ...midnight,
      account,
      functionName: "setConsumed",
      args: [group, CANCELLATION, account],
    });
    step({ phase: "signing", detail: "Confirm cancellation in your wallet." });
    return (await confirm(await wallet.writeContract(request))).transactionHash;
  }
  if (quote.blueMarketId === NO_BLUE_MARKET)
    throw new Error("This quote uses wallet funding.");
  const block = await reader.getBlock();
  if (!cancelled && remaining && block.timestamp <= quote.expiry)
    throw new Error(
      "Cancel the quote before withdrawing its Morpho Blue funding.",
    );
  const params = await readBlueMarket(
    reader,
    verified.blue,
    quote.blueMarketId,
    verified.market.loanToken,
  );
  const callback = await reader.readContract({
    address: verified.blueFactory,
    abi: blueFactoryAbi,
    functionName: "callbackOf",
    args: [account, quote.salt],
  });
  const blue = { address: verified.blue, abi: blueAbi } as const;
  const [shares] = await reader.readContract({
    ...blue,
    functionName: "position",
    args: [quote.blueMarketId, callback],
  });
  if (!shares)
    throw new Error(
      "There are no remaining Morpho Blue shares for this quote.",
    );
  const { request: withdraw } = await reader.simulateContract({
    ...blue,
    account,
    functionName: "withdraw",
    args: [params, 0n, shares, callback, account],
  });
  step({
    phase: "signing",
    detail: "Confirm the Morpho Blue withdrawal in your wallet.",
  });
  return (await confirm(await wallet.writeContract(withdraw))).transactionHash;
}
