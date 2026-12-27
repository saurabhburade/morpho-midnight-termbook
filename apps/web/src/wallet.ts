import { remember, type FundingAction } from "./base-adapters";
import {
  canTrade,
  baseReader,
  guardedProvider,
  verifyBase,
  compatiblePosition,
  checkSession,
} from "./base-trading";
import {
  clientFor,
  marketId,
  networks,
} from "../../../packages/sdk/src/chain.ts";
import { readWalletFunding, collateralRequirement } from "./wallet-funding";
import {
  type Address,
  type PublicClient,
  type Hex,
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  custom,
  defineChain,
  encodeFunctionData,
  erc20Abi,
  parseEventLogs,
  toHex,
  zeroAddress,
} from "viem";
import {
  readBlueFunding,
  availableWalletFunds,
  blueLendPosition,
  blueFundingShortfall,
  type LendSource,
} from "./blue-funding";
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
import { limitPriceCode } from "../../../packages/sdk/src/math.ts";
import {
  CANCELLATION,
  NO_BLUE_MARKET,
  type Quote,
  digestQuote,
  fixedHex,
  parseSignedQuote,
  typedQuote,
  usesExactApr,
  uint,
} from "../../../packages/sdk/src/quote.ts";
import {
  type Deployment,
  type QuoteAction,
  type QuoteInput,
  amount,
  formatTokenUnits,
  networkName,
  quoteExpiryHours,
  request,
  validQuoteExpiry,
} from "./market";

import {
  ReceiptError,
  type CompletedTransactionStep,
  type TransactionProgress,
} from "./transaction";
import type { WalletSession } from "./wallet-config";
import { READ_MULTICALL } from "../../../packages/sdk/src/rpc-batch.ts";
import type { PositionAction } from "./position-action";
import type { BlueSupplyDeposit } from "./portfolio-blue";

async function verifiedDeployment(
  reader: PublicClient,
  deployment: Deployment,
) {
  const live = deployment.chainId === 8453;
  const [verified] = await Promise.all([
    readDeployment(reader, deployment),
    live ? verifyBase(reader) : undefined,
  ]);
  if (
    (live &&
      (!!verified.supportsExactApr !== !!deployment.supportsExactApr ||
        verified.loanSymbol !== deployment.loanSymbol ||
        verified.collateralSymbol !== deployment.collateralSymbol ||
        verified.tenors.join(",") !== deployment.tenors.join(",") ||
        verified.market.collateralParams[0].lltv.toString() !==
          deployment.lltv ||
        verified.market.collateralParams[0].oracle !== deployment.oracle)) ||
    verified.tradingMarketId !== deployment.tradingMarketId ||
    verified.wrapped !== deployment.wrappedCollateral ||
    verified.wrappedIndex !== deployment.wrappedCollateralIndex ||
    verified.market.loanToken !== deployment.loanToken ||
    verified.loanDecimals !== deployment.loanDecimals ||
    verified.collateralDecimals !== deployment.collateralDecimals
  )
    throw new Error(
      "Market token metadata changed. Refresh before continuing.",
    );
  return verified;
}

async function context(
  deployment: Deployment,
  { account, provider: source }: WalletSession,
  writing: boolean,
  step?: TransactionProgress,
) {
  const live = deployment.chainId === 8453;
  if ((writing || live) && !canTrade(deployment))
    throw new Error("Trading disabled for this deployment.");
  const session = { account, provider: source };
  if (live && writing) await checkSession(session);
  const chain = defineChain({
    id: deployment.chainId,
    name: networkName(deployment.network),
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: {
      default: {
        http: [live ? "https://mainnet.base.org" : "http://127.0.0.1:8545"],
      },
    },
  });
  const transport = custom(source);
  const reader = live
    ? baseReader()
    : createPublicClient({
        chain,
        transport,
        batch: { multicall: READ_MULTICALL },
      });
  if ((await reader.getChainId()) !== chain.id) {
    if (live || !writing)
      throw new Error(
        `Switch your wallet to chain ${chain.id} to read this position.`,
      );
    await source.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: toHex(chain.id) }],
    });
  }
  if (writing && !live) {
    const version = await reader.request({ method: "web3_clientVersion" });
    if (!version.toLowerCase().includes("anvil"))
      throw new Error("Connect your wallet to a local Anvil fork to transact.");
  }
  const verified = await verifiedDeployment(reader, deployment);
  let digest: Hex | undefined;
  const wallet = createWalletClient({
    account,
    chain,
    transport: live
      ? custom(
          guardedProvider(
            session,
            reader,
            [
              verified.product,
              verified.core,
              verified.blue,
              verified.blueFactory,
              verified.market.loanToken,
              verified.wrapped,
            ],
            () => digest,
          ),
          { retryCount: 0 },
        )
      : transport,
  });
  const prepareSignature = async (quote: Quote) => {
    if (!live) return;
    digest = digestQuote(verified.chainId, verified.product, quote);
    if (
      (await reader.readContract({
        ...productConfig(verified.product),
        functionName: "quoteDigest",
        args: [quote],
      })) !== digest
    )
      throw new Error("Quote domain mismatch.");
  };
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
        checkReplacement: !live,
        pollingInterval: live ? 2000 : 400,
        timeout: 90_000,
      })
      .catch(() => {
        throw new ReceiptError(hash, false, stepLabel);
      });
    if (live && receipt.transactionHash !== hash)
      throw new ReceiptError(hash, false, stepLabel);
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
    const walletBid =
      token === verified.market.loanToken && spender === verified.core;
    // Spend only the incremental amount. Keep the unused budgets of all open
    // maker orders approved when this same wallet takes a quote or repays.
    const funding =
      token === verified.wrapped || walletBid
        ? await readWalletFunding(deployment.id, account, walletBid)
        : undefined;
    if (funding && funding.token.toLowerCase() !== token.toLowerCase())
      throw new Error(
        "Wallet funding resource changed. Refresh and try again.",
      );
    if (funding) collateralRequirement(funding, needed);
    // Balances are shared across spenders; allowances are not.
    const reserve =
      funding && funding.spender.toLowerCase() === spender.toLowerCase()
        ? BigInt(funding.reserved)
        : 0n;
    const required = uint(needed + reserve, 256);
    if (
      live &&
      required >
        (await reader.readContract({
          ...call,
          functionName: "balanceOf",
          args: [account],
        }))
    )
      throw new Error("Approval including reservations exceeds your balance.");
    const allowance = await reader.readContract({
      ...call,
      functionName: "allowance",
      args: [account, spender],
    });
    if (allowance < required) {
      if (
        live &&
        reserve > 0n &&
        !window.confirm(
          "Approve " +
            required +
            " base units including " +
            reserve +
            " reserved for other quotes? Spender " +
            spender,
        )
      )
        throw new Error("Approval declined.");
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
  return {
    reader,
    wallet,
    verified,
    confirm,
    approve,
    authorize,
    midnight,
    prepareSignature,
  };
}

export async function publishQuote(
  deployment: Deployment,
  session: WalletSession,
  input: QuoteInput,
  step: TransactionProgress,
) {
  if (input.revolving && !input.directWallet)
    throw new Error("Revolving bids require direct wallet funds.");
  if (input.lockCollateral && (input.buy || deployment.chainId !== 8453))
    throw new Error("Collateral locking is not available yet.");
  const { account } = session;
  let cap = uint(amount(input.cap, deployment.loanDecimals), 128);
  if (cap === 0n || cap === CANCELLATION)
    throw new Error("Enter a valid quote cap.");
  if (!deployment.tenors.includes(input.tenor))
    throw new Error("Unsupported quote tenor.");
  if (!validQuoteExpiry(input.hours))
    throw new Error("Enter a valid quote expiry.");
  const apr = amount(input.apr, 16);
  const blueMarket =
    input.buy && !input.directWallet
      ? fixedHex(input.blueMarket, 32)
      : NO_BLUE_MARKET;
  if (input.directWallet && (!input.buy || input.funding !== "wallet"))
    throw new Error("Select wallet funding.");
  if (
    input.buy &&
    !input.directWallet &&
    (blueMarket === NO_BLUE_MARKET ||
      (deployment.chainId === 8453 &&
        blueMarket !== deployment.tradingMarketId))
  )
    throw new Error("Enter a Morpho Blue market ID.");
  const wethCap = input.buy
    ? 0n
    : uint(amount(input.maxCollateral, deployment.collateralDecimals), 128);
  const wethRate = input.buy ? 0n : uint(input.collateralPerUnitWad, 128);
  if (!input.buy && (wethCap === 0n || wethRate === 0n))
    throw new Error("Enter a valid collateral amount.");

  const {
    reader,
    wallet,
    verified,
    approve,
    authorize,
    confirm,
    prepareSignature,
  } = await context(deployment, session, true, step);
  const exactApr = usesExactApr(deployment.chainId, verified.supportsExactApr);
  const readQuoteTerms = async () => {
    const block = await reader.getBlock();
    const terms = await previewMarketTerms(
      reader,
      deployment.product,
      verified.tradingMarketId,
      input.tenor,
      block.timestamp,
      block.number,
    );
    if (exactApr && (terms.continuousFee || terms.settlementFee))
      throw new Error("APR settlement requires a zero-fee market.");
    const tick = limitPriceCode(
      deployment.chainId,
      apr,
      input.tenor,
      terms.tickSpacing,
      input.buy,
      verified.supportsExactApr,
    );
    if (input.reviewedTick !== undefined && tick !== input.reviewedTick)
      throw new Error("The price grid changed. Review the quote again.");
    return { block, terms, tick };
  };
  if (exactApr || input.reviewedTick !== undefined) await readQuoteTerms();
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
  if (!input.buy) {
    collateralRequirement(
      await readWalletFunding(deployment.id, account),
      wethCap,
    );
  }
  await authorize();
  if (params) {
    let funding = await readBlueFunding(
      deployment.id,
      account,
      blueMarket,
      input.tenor,
      salt,
    );
    if (input.funding === "wallet") {
      const fundedCap = () => {
        const available = BigInt(funding.availableToQuote);
        // Blue rounds supply shares down. Keep the wallet debit at the
        // reviewed amount and allow at most one base unit less in the quote.
        if (cap > 1n && available === cap - 1n) cap = available;
      };
      fundedCap();
      // Reuse a confirmed deposit when signing or publication is retried.
      const assets = blueFundingShortfall(cap, funding);
      if (assets > cap)
        throw new Error(
          "Existing Blue reservations exceed this deposit's balance. Resolve those quotes before adding a new order.",
        );
      if (assets > 0n) {
        const [balance, reserved] = await Promise.all([
          reader.readContract({
            address: verified.market.loanToken,
            abi: erc20Abi,
            functionName: "balanceOf",
            args: [account],
          }),
          request<{ reserved: string; balanceReserved?: string }>(
            `/reserved?${new URLSearchParams({ deployment: deployment.id, wallet: account, side: "bid" })}`,
          ),
        ]);
        if (
          assets >
          availableWalletFunds(
            balance,
            reserved.balanceReserved ?? reserved.reserved,
          )
        )
          throw new Error(
            "Insufficient unreserved wallet funds for the Blue deposit.",
          );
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
            detail: "Create your Blue funding position for this limit order.",
            stepLabel: "Blue funding setup",
          });
          await confirm(
            await wallet.writeContract({
              ...factory,
              functionName: "createBlueBuyCallback",
              args: [account, salt],
            }),
            "Blue funding setup",
          );
          callback = await callbackFor();
        }
        if (callback === zeroAddress)
          throw new Error("Blue funding position creation failed.");
        await approve(verified.market.loanToken, verified.blue, assets);
        const { request: supply, result } = await reader.simulateContract({
          address: verified.blue,
          abi: blueAbi,
          account,
          functionName: "supply",
          args: [params, assets, 0n, callback, "0x"],
        });
        if (result[1] === 0n)
          throw new Error("Deposit would mint zero Blue shares.");
        step({
          phase: "signing",
          detail:
            "Deposit into the selected Blue market to earn variable interest while your limit order waits.",
          stepLabel: "Blue deposit",
        });
        if (deployment.chainId === 8453) remember(deployment, account, salt);
        await confirm(await wallet.writeContract(supply), "Blue deposit");
        funding = await readBlueFunding(
          deployment.id,
          account,
          blueMarket,
          input.tenor,
          salt,
        );
        fundedCap();
      }
    }
    if (cap > BigInt(funding.availableToQuote))
      throw new Error(
        "Insufficient unreserved funds in the selected Blue deposit. Choose Wallet or reduce the amount.",
      );
  } else {
    await approve(
      input.buy ? verified.market.loanToken : verified.wrapped,
      input.buy ? verified.core : verified.product,
      input.buy ? cap : wethCap,
    );
  }
  const { block, terms, tick } = await readQuoteTerms();
  const quote: Quote = {
    maker: account,
    buy: input.buy,
    tenor: input.tenor,
    start: block.timestamp,
    expiry:
      block.timestamp + BigInt(quoteExpiryHours(input.buy, input.hours) * 3600),
    tick,
    maxAssets: cap,
    continuousFeeCap: terms.continuousFee,
    allowedTaker: zeroAddress,
    tradingMarketId: verified.tradingMarketId,
    policyHash: verified.policyHash,
    salt,
    collateralPerUnitWad: wethRate,
    maxCollateral: wethCap,
    revolving: !!input.revolving,
    lockCollateral: !!input.lockCollateral,
    blueMarketId: blueMarket,
  };
  step({
    phase: "signing",
    detail: "Sign the quote’s EIP-712 message in your wallet.",
  });
  await prepareSignature(quote);
  if (deployment.chainId === 8453) remember(deployment, account, quote);
  if (quote.lockCollateral) {
    const { request: lock } = await reader.simulateContract({
      ...productConfig(verified.product),
      account,
      functionName: "lockQuoteCollateral",
      args: [quote],
    });
    step({
      phase: "signing",
      detail: "Lock the reviewed collateral before signing.",
      stepLabel: "Lock collateral",
    });
    await confirm(await wallet.writeContract(lock), "Lock collateral");
    step({ phase: "signing", detail: "Sign the escrow-backed quote." });
  }
  const signature = await wallet.signTypedData(
    typedQuote(verified.chainId, verified.product, quote),
  );
  step({
    phase: "syncing",
    detail: "Publishing the signed quote and checking for matching orders.",
  });
  const expected = digestQuote(verified.chainId, verified.product, quote);
  if (deployment.chainId === 8453) {
    await checkSession(session);
    if (
      (await reader.readContract({
        ...productConfig(verified.product),
        functionName: "validateQuote",
        args: [quote, signature],
      })) !== expected
    )
      throw new Error("Invalid Base quote signature.");
  }
  const published = await request<{
    id: Hex;
    matching?: { hashes: Hex[]; failed: boolean };
  }>(`/quotes?deployment=${encodeURIComponent(deployment.id)}`, {
    body: { quote, signature },
  });
  if (deployment.chainId === 8453 && published.id !== expected)
    throw new Error("Unexpected quote ID. Check My quotes before retrying.");
  return published;
}

export async function fillQuote(
  deployment: Deployment,
  session: WalletSession,
  id: Hex,
  units: bigint,
  limit: bigint,
  collateral: bigint,
  step: TransactionProgress,
  source: LendSource = { type: "wallet" },
  reviewed?: Pick<
    import("./market").QuoteRow,
    "buy" | "maker" | "tenor" | "tick"
  >,
) {
  const { account } = session;
  const { reader, wallet, verified, confirm, approve, authorize } =
    await context(deployment, session, true, step);
  const payload = await request<{ id: Hex; signed: unknown }>(
    `/quotes/${id}?deployment=${encodeURIComponent(deployment.id)}`,
  );
  const { quote, signature } = parseSignedQuote(payload.signed);
  if (
    (deployment.chainId === 8453 &&
      (!reviewed ||
        reviewed.maker !== quote.maker ||
        reviewed.tick !== quote.tick ||
        reviewed.buy !== quote.buy ||
        reviewed.tenor !== quote.tenor)) ||
    payload.id !== id ||
    quote.tradingMarketId !== verified.tradingMarketId ||
    quote.policyHash !== verified.policyHash ||
    digestQuote(verified.chainId, verified.product, quote) !== id
  )
    throw new Error("Quote does not match the selected deployment.");
  if (quote.maker === account)
    throw new Error("Your wallet cannot fill its own quote.");
  if (deployment.chainId === 8453) {
    const product = productConfig(verified.product);
    const [digest, status, block] = await Promise.all([
      reader.readContract({
        ...product,
        functionName: "validateQuote",
        args: [quote, signature],
      }),
      reader.readContract({
        ...product,
        functionName: "quoteStatus",
        args: [quote],
      }),
      reader.getBlock(),
    ]);
    if (
      digest !== id ||
      status[4] ||
      !status[3] ||
      quote.start > block.timestamp ||
      quote.expiry < block.timestamp ||
      (quote.allowedTaker !== zeroAddress && quote.allowedTaker !== account) ||
      units <= 0n ||
      limit <= 0n ||
      (quote.buy && collateral <= 0n)
    )
      throw new Error(
        "Quote is unavailable. Refresh and review the order again.",
      );
  }
  if (source.type === "blue") {
    if (quote.buy)
      throw new Error("Blue funding is only available when lending.");
    const funding = await readBlueFunding(
      deployment.id,
      account,
      source.market,
      quote.tenor,
      source.salt,
    );
    const position = blueLendPosition(funding, source, limit);
    if (
      deployment.chainId === 8453 &&
      (source.market !== verified.tradingMarketId ||
        position.callback === zeroAddress ||
        position.callback.toLowerCase() !==
          (
            await reader.readContract({
              address: verified.blueFactory,
              abi: blueFactoryAbi,
              functionName: "callbackOf",
              args: [account, source.salt],
            })
          ).toLowerCase())
    )
      throw new Error("Blue callback mismatch.");
    const params = await readBlueMarket(
      reader,
      verified.blue,
      source.market,
      verified.market.loanToken,
    );
    const { request: withdrawal } = await reader.simulateContract({
      address: verified.blue,
      abi: blueAbi,
      account,
      functionName: "withdraw",
      args: [params, limit, 0n, position.callback, account],
    });
    step({
      phase: "signing",
      detail: "Withdraw unreserved Blue funds to your wallet before lending.",
      stepLabel: "Blue withdrawal",
    });
    await confirm(await wallet.writeContract(withdrawal), "Blue withdrawal");
  }
  if (!quote.buy) {
    const [reserved, balance] = await Promise.all([
      request<{ reserved: string; balanceReserved?: string }>(
        `/reserved?${new URLSearchParams({ deployment: deployment.id, wallet: account, side: "bid" })}`,
      ),
      reader.readContract({
        address: verified.market.loanToken,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [account],
      }),
    ]);
    if (
      limit >
      availableWalletFunds(
        balance,
        reserved.balanceReserved ?? reserved.reserved,
      )
    )
      throw new Error("Insufficient unreserved wallet funds for this lend.");
  }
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
  const current = await position(
    reader,
    id,
    session.account,
    block,
    verified.core,
  );
  assertPosition(deployment, current, id);
  return current;
}

function assertPosition(d: Deployment, current: Position, id: Hex) {
  if (
    d.chainId === 8453 &&
    (!compatiblePosition(d, id, Number(current.market.maturity)) ||
      marketId(current.market) !== id ||
      !(
        current.debt ||
        current.credit ||
        current.collateral.some((c) => c.assets)
      ))
  )
    throw new Error("No compatible Midnight position for this account.");
}
export async function closePosition(
  deployment: Deployment,
  session: WalletSession,
  id: Hex,
  operation: PositionAction,
  step: TransactionProgress,
  requestedAmount?: bigint,
  reviewedCollateral?: bigint,
) {
  const { account } = session;
  const { reader, wallet, verified, approve, confirm, midnight } =
    await context(deployment, session, true, step);
  const current = await position(reader, id, account, undefined, verified.core);
  assertPosition(deployment, current, id);
  if (
    deployment.chainId === 8453 &&
    ((operation === "redeem" && requestedAmount !== current.redeemable) ||
      (operation === "withdraw" &&
        requestedAmount !== current.collateral[0]?.assets))
  )
    throw new Error("Balances changed. Review this position again.");
  let hash: Hex;
  if (operation === "repay" || operation === "repay-partial") {
    if (!current.debt)
      throw new Error("This position has no outstanding debt.");
    const assets = operation === "repay" ? current.debt : requestedAmount;
    if (!assets || assets <= 0n || assets > current.debt)
      throw new Error("Enter a repayment amount up to the outstanding debt.");
    if (operation === "repay-partial" && assets === current.debt)
      throw new Error(
        "Debt changed. Reopen this position to review full repayment.",
      );
    const collateralIndex = current.collateral.findIndex(
      ({ token }) => token.toLowerCase() === verified.wrapped.toLowerCase(),
    );
    const collateral = current.collateral[collateralIndex]?.assets ?? 0n;
    if (
      operation === "repay" &&
      (requestedAmount !== assets ||
        reviewedCollateral !== collateral ||
        current.collateral.some(
          ({ assets }, index) => index !== collateralIndex && assets > 0n,
        ))
    )
      throw new Error("Balances changed. Reopen this position to review them.");
    await approve(current.market.loanToken, verified.core, assets);
    const repayment = {
      functionName: "repay",
      args: [current.market, assets, account, zeroAddress, "0x"],
    } as const;
    if (operation === "repay" && collateral > 0n) {
      const { request } = await reader.simulateContract({
        ...midnight,
        account,
        functionName: "multicall",
        args: [
          [
            encodeFunctionData({ abi: midnightAbi, ...repayment }),
            encodeFunctionData({
              abi: midnightAbi,
              functionName: "withdrawCollateral",
              args: [
                current.market,
                BigInt(collateralIndex),
                collateral,
                account,
                account,
              ],
            }),
          ],
        ],
      });
      step({
        phase: "signing",
        detail: "Confirm repayment and collateral release in your wallet.",
      });
      hash = await wallet.writeContract(request);
    } else {
      const { request } = await reader.simulateContract({
        ...midnight,
        account,
        ...repayment,
      });
      step({ phase: "signing", detail: "Confirm repayment in your wallet." });
      hash = await wallet.writeContract(request);
    }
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
      (p) => p.token.toLowerCase() === verified.wrapped.toLowerCase(),
    );
    if (index < 0)
      throw new Error("This market does not support the selected collateral.");
    const assets = current.collateral[index]?.assets;
    if (operation === "withdraw" && (current.debt || !assets))
      throw new Error("Repay your debt before releasing the collateral.");
    const requested = operation === "withdraw" ? assets : requestedAmount;
    if (!requested || requested <= 0n || requested >= 2n ** 128n)
      throw new Error("Enter a positive collateral amount.");
    if (operation !== "add-collateral" && requested > (assets ?? 0n))
      throw new Error("The amount exceeds your posted collateral.");
    if (operation === "add-collateral") {
      const balance = await reader.readContract({
        address: verified.wrapped,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [account],
      });
      if (requested > balance)
        throw new Error("The amount exceeds your wallet collateral balance.");
      await approve(verified.wrapped, verified.core, requested);
      const { request } = await reader.simulateContract({
        ...midnight,
        account,
        functionName: "supplyCollateral",
        args: [current.market, BigInt(index), requested, account],
      });
      step({
        phase: "signing",
        detail: "Confirm the collateral addition in your wallet.",
      });
      hash = await wallet.writeContract(request);
    } else {
      const { request } = await reader
        .simulateContract({
          ...midnight,
          account,
          functionName: "withdrawCollateral",
          args: [current.market, BigInt(index), requested, account, account],
        })
        .catch((error: unknown) => {
          const revert =
            error instanceof BaseError
              ? error.walk(
                  (cause) => cause instanceof ContractFunctionRevertedError,
                )
              : undefined;
          if (
            revert instanceof ContractFunctionRevertedError &&
            revert.data?.errorName === "UnhealthyBorrower"
          )
            throw new Error(
              "Removing this amount would leave your position unhealthy. Remove less collateral or repay more debt first.",
            );
          throw error;
        });
      step({
        phase: "signing",
        detail: "Confirm the collateral release in your wallet.",
      });
      hash = await wallet.writeContract(request);
    }
  }
  return (await confirm(hash)).transactionHash;
}

export async function manageQuote(
  deployment: Deployment,
  session: WalletSession,
  id: Hex,
  operation: QuoteAction,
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
    quote.tradingMarketId !== verified.tradingMarketId ||
    quote.policyHash !== verified.policyHash ||
    digestQuote(verified.chainId, verified.product, quote) !== id ||
    quote.maker !== account
  )
    throw new Error("Only the maker can manage this quote.");
  if (
    operation !== "cancel" &&
    (!quote.buy || quote.blueMarketId === NO_BLUE_MARKET)
  )
    throw new Error("This quote has no Morpho Blue funding.");
  const product = productConfig(verified.product);
  const block = operation === "cancel" ? undefined : await reader.getBlock();
  const status = {
    ...product,
    functionName: "quoteStatus" as const,
    args: [quote],
  } as const;
  const [, group, , remaining, cancelled] = await reader.readContract({
    ...status,
    blockNumber: block?.number,
  });
  const open =
    !cancelled &&
    (remaining > 0n || quote.revolving) &&
    (!block || block.timestamp <= quote.expiry);
  if (!open && operation === "cancel")
    throw new Error("This quote is already closed.");
  if (open && operation === "withdraw-blue")
    throw new Error(
      "Cancel the quote before withdrawing its Morpho Blue funding.",
    );
  if (operation === "cancel" && quote.lockCollateral) {
    const { request } = await reader.simulateContract({
      ...product,
      account,
      functionName: "withdrawQuoteCollateral",
      args: [quote, true],
    });
    step({
      phase: "signing",
      detail: "Cancel the quote and return unused collateral to your wallet.",
    });
    return (await confirm(await wallet.writeContract(request))).transactionHash;
  }
  let minimumBlock = block?.number;
  if (open) {
    const { request } = await reader.simulateContract({
      ...midnight,
      account,
      functionName: "setConsumed",
      args: [group, CANCELLATION, account],
    });
    const stepLabel =
      operation === "cancel-and-withdraw" ? "Cancel quote" : undefined;
    step({
      phase: "signing",
      detail: "Confirm cancellation in your wallet.",
      stepLabel,
    });
    const receipt = await confirm(
      await wallet.writeContract(request),
      stepLabel,
    );
    if (operation === "cancel") return receipt.transactionHash;
    minimumBlock = receipt.blockNumber;
    const [, , , , confirmedCancelled] = await reader.readContract({
      ...status,
      blockNumber: minimumBlock,
    });
    if (!confirmedCancelled)
      throw new Error("Quote cancellation was not confirmed.");
  }
  return withdrawBlue(
    deployment,
    account,
    quote.blueMarketId,
    quote.salt,
    quote.tenor,
    { reader, wallet, verified, confirm },
    step,
    { minimumBlock },
  );
}

export async function withdrawBlueSupply(
  deployment: Deployment,
  session: WalletSession,
  market: Hex,
  deposit: BlueSupplyDeposit,
  step: TransactionProgress,
  reviewedShares?: bigint,
) {
  const trading = await context(deployment, session, true, step);
  verifyBlueDeposit(trading.verified, market, deposit);
  return withdrawBlue(
    deployment,
    session.account,
    market,
    deposit.salt,
    trading.verified.tenors[0],
    trading,
    step,
    { expectedCallback: deposit.callback, reviewedShares },
  );
}

function verifyBlueDeposit(
  verified: Awaited<ReturnType<typeof context>>["verified"],
  market: Hex,
  deposit: Pick<BlueSupplyDeposit, "factory">,
) {
  if (
    market.toLowerCase() !== verified.tradingMarketId.toLowerCase() ||
    deposit.factory.toLowerCase() !== verified.blueFactory.toLowerCase()
  )
    throw new Error("Blue funding does not match the selected deployment.");
}

export async function previewBlueSupplyWithdrawal(
  deployment: Deployment,
  account: Address,
  market: Hex,
  source: Pick<BlueSupplyDeposit, "factory" | "salt">,
) {
  if (!canTrade(deployment))
    throw new Error("Trading disabled for this deployment.");
  const reader =
    deployment.chainId === 8453 ? baseReader() : clientFor("/api/dev/rpc");
  // Read-only calls can use the pinned contracts while the product is being
  // verified. Never expose a preview until all checks have succeeded.
  const pin = networks[deployment.network];
  const [verified, { assets, shares, callback }] = await Promise.all([
    verifiedDeployment(reader, deployment),
    simulateBlueWithdrawal(deployment, account, market, source.salt, reader, {
      blue: pin.blue as Address,
      blueFactory: pin.blueFactory as Address,
    }),
    checkBlueReservations(
      deployment,
      account,
      market,
      source.salt,
      deployment.tenors[0],
    ),
  ]);
  verifyBlueDeposit(verified, market, source);
  return { assets, shares, callback };
}

type BlueWithdrawalChecks = {
  expectedCallback?: Address;
  minimumBlock?: bigint;
  reviewedShares?: bigint;
};

async function checkBlueReservations(
  deployment: Deployment,
  account: Address,
  market: Hex,
  salt: Hex,
  tenor: number,
  minimumBlock?: bigint,
) {
  const funding = await readBlueFunding(
    deployment.id,
    account,
    market,
    tenor,
    salt,
  );
  if (
    minimumBlock !== undefined &&
    BigInt(funding.snapshot.blockNumber) < minimumBlock
  )
    throw new Error(
      "Blue funding is still catching up. Try the withdrawal again.",
    );
  if (BigInt(funding.reserved) > 0n)
    throw new Error(
      "Cancel all open quotes sharing this Blue funding position before withdrawing.",
    );
}

async function simulateBlueWithdrawal(
  deployment: Deployment,
  account: Address,
  market: Hex,
  salt: Hex,
  reader: PublicClient,
  { blue: blueAddress, blueFactory }: { blue: Address; blueFactory: Address },
  { expectedCallback, reviewedShares }: BlueWithdrawalChecks = {},
) {
  const blue = { address: blueAddress, abi: blueAbi } as const;
  const [params, callback] = await Promise.all([
    readBlueMarket(reader, blueAddress, market, deployment.loanToken),
    reader.readContract({
      address: blueFactory,
      abi: blueFactoryAbi,
      functionName: "callbackOf",
      args: [account, salt],
    }),
  ]);
  if (
    callback === zeroAddress ||
    (expectedCallback &&
      callback.toLowerCase() !== expectedCallback.toLowerCase())
  )
    throw new Error("Blue funding account changed.");
  const [shares] = await reader.readContract({
    ...blue,
    functionName: "position",
    args: [market, callback],
  });
  if (!shares)
    throw new Error(
      "There are no remaining Morpho Blue shares in this deposit.",
    );
  if (reviewedShares !== undefined && shares !== reviewedShares)
    throw new Error(
      "The deposit shares changed. Reopen the withdrawal to review the new balance.",
    );
  const { request: withdraw, result } = await reader.simulateContract({
    ...blue,
    account,
    functionName: "withdraw",
    args: [params, 0n, shares, callback, account],
  });
  return { withdraw, assets: result[0], shares, callback };
}

async function withdrawBlue(
  deployment: Deployment,
  account: Address,
  market: Hex,
  salt: Hex,
  tenor: number,
  trading: Pick<
    Awaited<ReturnType<typeof context>>,
    "reader" | "wallet" | "verified" | "confirm"
  >,
  step: TransactionProgress,
  checks: BlueWithdrawalChecks = {},
) {
  await checkBlueReservations(
    deployment,
    account,
    market,
    salt,
    tenor,
    checks.minimumBlock,
  );
  const { withdraw, assets } = await simulateBlueWithdrawal(
    deployment,
    account,
    market,
    salt,
    trading.reader,
    trading.verified,
    checks,
  );
  const amount = formatTokenUnits(assets, deployment.loanDecimals);
  step({
    phase: "signing",
    detail: `Confirm the withdrawal of about ${amount} ${deployment.loanSymbol} from Morpho Blue to your wallet.`,
  });
  return (await trading.confirm(await trading.wallet.writeContract(withdraw)))
    .transactionHash;
}

export async function matchQuotes(
  deployment: Deployment,
  session: WalletSession,
  match: import("./market").Match,
  step: TransactionProgress,
) {
  const { reader, verified, wallet, confirm } = await context(
    deployment,
    session,
    true,
    step,
  );
  const load = async (row: import("./market").QuoteRow) => {
    const payload = await request<{ signed: unknown }>(
      `/quotes/${row.id}?deployment=${encodeURIComponent(deployment.id)}`,
    );
    const signed = parseSignedQuote(payload.signed);
    const q = signed.quote;
    if (
      q.tradingMarketId !== verified.tradingMarketId ||
      q.policyHash !== verified.policyHash ||
      q.maker !== row.maker ||
      q.tick !== row.tick ||
      q.tenor !== row.tenor ||
      q.buy !== row.buy ||
      digestQuote(verified.chainId, verified.product, q) !== row.id
    )
      throw new Error("Signed match changed. Refresh the book.");
    return signed;
  };
  const [bid, ask] = await Promise.all([load(match.bid), load(match.ask)]);
  const { request: tx, result } = await reader.simulateContract({
    ...productConfig(verified.product),
    account: session.account,
    functionName: "matchQuotes",
    args: [
      bid.quote,
      bid.signature,
      ask.quote,
      ask.signature,
      uint(match.units, 128),
    ],
  });
  if (result[1] !== match.buyerAssets || result[2] !== match.sellerAssets)
    throw new Error("Match amounts changed. Review again.");
  step({
    phase: "signing",
    detail: "Confirm settlement of both signed orders in your wallet.",
  });
  return (await confirm(await wallet.writeContract(tx))).transactionHash;
}

export async function manageFunding(
  d: Deployment,
  session: WalletSession,
  action: FundingAction,
  step: TransactionProgress,
) {
  if (d.chainId !== 8453) throw new Error("Base only");
  const { account } = session;
  const ctx = await context(d, session, true, step);
  const { verified, midnight, wallet, reader, confirm } = ctx;
  if (action.kind === "recover")
    return withdrawBlue(
      d,
      account,
      verified.tradingMarketId,
      action.salt,
      d.tenors[0],
      ctx,
      step,
      { expectedCallback: action.callback },
    );
  if (action.kind === "revoke") {
    if (
      !(await reader.readContract({
        ...midnight,
        functionName: "isAuthorized",
        args: [account, verified.product],
      }))
    )
      throw new Error("Already revoked.");
    step({ phase: "signing", detail: "Revoke this product on Midnight." });
    return (
      await confirm(
        await wallet.writeContract({
          ...midnight,
          functionName: "setIsAuthorized",
          args: [verified.product, false, account],
        }),
      )
    ).transactionHash;
  }
  const q = action.quote;
  const product = productConfig(verified.product);
  if (
    q.maker !== account ||
    q.policyHash !== verified.policyHash ||
    q.tradingMarketId !== verified.tradingMarketId
  )
    throw new Error("Quote scope mismatch.");
  const [id, group, , remaining, cancelled] = await reader.readContract({
    ...product,
    functionName: "quoteStatus",
    args: [q],
  });
  if (id !== digestQuote(8453, verified.product, q))
    throw new Error("Digest mismatch.");
  if (action.kind === "cancel-local") {
    if (q.lockCollateral) {
      const escrow = await reader.readContract({
        ...product,
        functionName: "collateralEscrow",
        args: [id],
      });
      if (!escrow && cancelled) throw new Error("Escrow already released.");
      const cancel =
        !cancelled &&
        remaining > 0n &&
        (await reader.getBlock()).timestamp <= q.expiry;
      step({
        phase: "signing",
        detail: "Return unused escrow and close this quote.",
      });
      return (
        await confirm(
          await wallet.writeContract({
            ...product,
            functionName: "withdrawQuoteCollateral",
            args: [q, cancel],
          }),
        )
      ).transactionHash;
    }
    if (cancelled) throw new Error("Already cancelled.");
    step({ phase: "signing", detail: "Cancel the exact quote digest." });
    return (
      await confirm(
        await wallet.writeContract({
          ...midnight,
          functionName: "setConsumed",
          args: [group, CANCELLATION, account],
        }),
      )
    ).transactionHash;
  }
  if (!q.revolving || cancelled) throw new Error("No active revolving quote.");
  const pos = await position(
    reader,
    action.id,
    account,
    undefined,
    verified.core,
  );
  assertPosition(d, pos, action.id);
  const [, capacity] = await reader.readContract({
    ...product,
    functionName: "revolvingPositions",
    args: [id, action.id],
  });
  const units = capacity < pos.redeemable ? capacity : pos.redeemable;
  if (!units)
    throw new Error("No redeemable units linked to this quote and position.");
  const { request: tx, result } = await reader.simulateContract({
    ...product,
    account,
    functionName: "redeemAndReplenish",
    args: [q, action.id, units],
  });
  if (
    !window.confirm(
      "Redeem " +
        formatTokenUnits(units, d.loanDecimals) +
        " " +
        d.loanSymbol +
        " and reopen " +
        formatTokenUnits(result, d.loanDecimals) +
        " of signed principal until expiry?",
    )
  )
    throw new Error("Replenishment declined.");
  step({ phase: "signing", detail: "Redeem and reopen principal." });
  return (await confirm(await wallet.writeContract(tx))).transactionHash;
}
