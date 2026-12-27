import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import {
  type Hex,
  isAddress,
  createWalletClient,
  erc20Abi,
  formatUnits,
  http,
  parseUnits,
  parseEventLogs,
  zeroAddress,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  APR_FLAG,
  CANCELLATION,
  CORE,
  DAY,
  NO_BLUE_MARKET,
  type Quote,
  type SignedQuote,
  address,
  blueAbi,
  blueFactoryAbi,
  clientFor,
  digestQuote,
  fixedHex,
  indicatedApr,
  json,
  loopbackUrl,
  midnightAbi,
  networks,
  parseSignedQuote,
  position,
  productConfig,
  previewMarketTerms,
  proposedTick,
  readDeployment,
  readBlueMarket,
  limitPriceCode,
  quotePrice,
  typedQuote,
  uint,
} from "../../../packages/sdk/src/index.ts";
import {
  configuredProfiles,
  selectProfile,
  listedIds,
} from "../../deployment-config.ts";
import {
  balances,
  deltas,
  fillReport,
  nativeInput,
  receiptInfo,
} from "./commands.ts";

const usage = `pnpm cli <command> [options]
  Select --trading-market BLUE_ID within the configured chain. Use --deployment ID to disambiguate chains.
  deployments
  sign lend|borrow --tenor 90 --cap LOAN_TOKENS --expires-in SECONDS --tick TICK [--start UNIX] [--allowed-taker ADDRESS]
      Use --apr PERCENT for exact APR on supported Base products or a proposed grid price elsewhere.
      Lend uses wallet funding by default. Add --revolving for reusable wallet bids. Use --blue-market ID --salt SALT for a funded Blue callback.
      Borrow requires --collateral-per-unit-wad INTEGER and --max-collateral RAW_UNITS. Use --publish to post the signature.
  blue-supply --blue-market ID --amount RAW_ASSETS [--salt SALT]
  blue-withdraw --blue-market ID --salt SALT --amount RAW_ASSETS|all
  publish --file PATH
  book [--tenor DAYS] [--json]
  quote --id DIGEST [--json]
  authorize [--revoke]
  approve --token loan|collateral|ADDRESS --spender core|product --amount RAW_UNITS
  fill --id DIGEST --units RAW_UNITS --limit RAW_ASSETS [--collateral RAW_UNITS] [--index 1]
  cancel --id DIGEST
  position --market ID --user ADDRESS
  repay|redeem --market ID --units RAW_UNITS
  replenish --id DIGEST --market ID --units RAW_UNITS
  withdraw-collateral --market ID --index N --amount RAW_UNITS
  liquidate --market ID --user ADDRESS --index N [--units RAW_UNITS | --amount RAW_UNITS] [--post] [--submit]
`;

type WireRow = {
  id: Hex;
  tick: number;
  unitPrice: string;
  indicatedAprWad: string | null;
  remaining: string;
  estimatedUnits: string;
  start: string;
  expiry: string;
  status: string;
  fundingStatus: string | null;
  fundingSource: "wallet" | "blue" | "collateral";
  allowedTaker: string;
};
type WireBook = {
  snapshot: { blockNumber: string; timestamp: string; stale: boolean };
  tenor: number;
  chainId: number;
  loanSymbol: string;
  loanDecimals: number;
  bids: WireRow[];
  asks: WireRow[];
};

function date(seconds: string | bigint) {
  const milliseconds = BigInt(seconds) * 1000n;
  return milliseconds <= 8640000000000000n
    ? new Date(Number(milliseconds)).toISOString()
    : String(seconds);
}

export function printBook(book: WireBook) {
  const { blockNumber, timestamp, stale } = book.snapshot;
  console.log(
    `\nChain ${book.chainId}  |  ${book.tenor / 86400} days  |  block ${blockNumber}  |  ${date(timestamp)}${stale ? " (stale)" : ""}  |  maturity = execution time + tenor`,
  );
  for (const [title, rows] of [
    ["BIDS — lenders offering funds", book.bids],
    ["ASKS — borrowers requesting funds", book.asks],
  ] as const) {
    console.log(title);
    if (rows.length === 0) console.log("  Empty");
    else
      console.table(
        rows.map((q) => ({
          Tick: q.tick,
          Price: formatUnits(BigInt(q.unitPrice), 18),
          "Indicated APR":
            q.indicatedAprWad === null
              ? "—"
              : `${formatUnits(BigInt(q.indicatedAprWad) / 10n ** 12n, 4)}%`,
          [`Remaining ${book.loanSymbol}`]: formatUnits(
            BigInt(q.remaining),
            book.loanDecimals,
          ),
          "Est. units": q.estimatedUnits,
          Funding: q.fundingSource,
          Start: date(q.start),
          Expiry: date(q.expiry),
          Status:
            q.fundingStatus && q.status === "currently unfillable"
              ? `${q.status} (${q.fundingStatus})`
              : q.status,
          Taker: q.allowedTaker === zeroAddress ? "Any" : q.allowedTaker,
          Quote: q.id,
        })),
      );
  }
  console.log(
    "APR uses the quoted unit price and simple 365-day annualization, before fees and per-fill rounding. Fill estimates use the funding available at the snapshot.",
  );
}

export function bookApi(
  base = process.env.BOOK_URL ?? "http://127.0.0.1:8080",
  deployment?: string,
  tradingMarketId?: Hex,
) {
  return async (path: string, payload?: unknown): Promise<unknown> => {
    const url = new URL(path, base);
    if (tradingMarketId)
      url.searchParams.set("tradingMarketId", tradingMarketId);
    if (deployment) url.searchParams.set("deployment", deployment);
    const result = await fetch(
      url,
      payload === undefined
        ? {}
        : {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: json(payload),
          },
    );
    const response: unknown = await result.json();
    if (!result.ok) {
      const message =
        response && typeof response === "object" && "error" in response
          ? String(response.error)
          : result.statusText;
      throw new Error(message);
    }
    return response;
  };
}

function rawDecimal(value: string, decimals: number) {
  if (
    !/^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(value) ||
    (value.split(".")[1]?.length ?? 0) > decimals
  ) {
    throw new Error(
      `Expected a nonnegative decimal with at most ${decimals} fractional digits`,
    );
  }
  return parseUnits(value, decimals);
}

export async function main(argv: string[]) {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      publish: { type: "boolean" },
      revoke: { type: "boolean" },
      post: { type: "boolean" },
      submit: { type: "boolean" },
      help: { type: "boolean" },
      tenor: { type: "string" },
      deployment: { type: "string" },
      "trading-market": { type: "string" },
      cap: { type: "string" },
      "expires-in": { type: "string" },
      start: { type: "string" },
      tick: { type: "string" },
      apr: { type: "string" },
      "fee-cap": { type: "string" },
      "collateral-per-unit-wad": { type: "string" },
      "max-collateral": { type: "string" },
      "weth-per-unit-wad": { type: "string" },
      "max-weth": { type: "string" },
      "allowed-taker": { type: "string" },
      salt: { type: "string" },
      "blue-market": { type: "string" },
      revolving: { type: "boolean" },
      out: { type: "string" },
      file: { type: "string" },
      id: { type: "string" },
      market: { type: "string" },
      user: { type: "string" },
      units: { type: "string" },
      amount: { type: "string" },
      collateral: { type: "string" },
      index: { type: "string" },
      limit: { type: "string" },
      token: { type: "string" },
      spender: { type: "string" },
    },
  });
  const [command, side] = positionals;
  const output = (value: unknown) =>
    console.log(json(value, values.json ? undefined : 2));
  if (!command || values.help || command === "help") {
    console.log(usage);
    return;
  }

  if (command === "deployments") {
    output(await bookApi()("/deployments"));
    return;
  }
  const profiles = await configuredProfiles();
  const trading = values["trading-market"]
    ? fixedHex(values["trading-market"], 32)
    : undefined;
  const selected = selectProfile(profiles, values.deployment);
  const ids = await listedIds(selected?.network ?? "ethereum");
  const tradingMarketId = trading ?? (ids.length === 1 ? ids[0] : undefined);
  if (!tradingMarketId)
    throw new Error(
      "Specify --trading-market BLUE_ID for the selected network",
    );
  const profile = selected ? { ...selected, tradingMarketId } : undefined;
  const api = bookApi(
    undefined,
    profile ? `${profile.id}-${tradingMarketId}` : undefined,
    tradingMarketId,
  );
  if (command === "publish") {
    if (!values.file) throw new Error("--file is required");
    output(
      await api(
        "/quotes",
        parseSignedQuote(JSON.parse(await readFile(values.file, "utf8"))),
      ),
    );
    return;
  }
  if (command === "quote") {
    output(await api(`/quotes/${fixedHex(values.id, 32)}`));
    return;
  }
  const readRpc =
    profile?.readRpc ??
    process.env.READ_RPC_URL ??
    process.env.WRITE_RPC_URL ??
    "http://127.0.0.1:8545";
  const reader = clientFor(readRpc);
  const deploymentFor = async (client: typeof reader) =>
    readDeployment(
      client,
      profile ?? {
        network: "ethereum",
        tradingMarketId,
        chainId: await client.getChainId(),
        product: address(process.env.PRODUCT_ADDRESS),
      },
    );
  if (command === "position") {
    const id = fixedHex(values.market, 32);
    const block = await reader.getBlock();
    const state = await position(
      reader,
      id,
      address(values.user),
      block.number,
      profile ? (await deploymentFor(reader)).core : CORE,
    );
    output({
      ...state,
      timestamp: block.timestamp,
      maturity: state.market.maturity,
      overdue: block.timestamp > state.market.maturity,
    });
    return;
  }
  const requestedTenor = values.tenor
    ? Number(uint(uint(values.tenor, 32) * DAY, 32))
    : undefined;
  if (command === "book") {
    const deployment = await deploymentFor(reader);
    const tenors =
      requestedTenor === undefined ? deployment.tenors : [requestedTenor];
    const books = await Promise.all(
      tenors.map(
        (tenor) =>
          api(
            `/book?tenor=${tenor}&tradingMarketId=${deployment.tradingMarketId}`,
          ) as Promise<WireBook>,
      ),
    );
    if (values.json) output(books);
    else books.forEach(printBook);
    return;
  }
  if (command === "sign") {
    if (side !== "lend" && side !== "borrow")
      throw new Error("Choose sign lend or sign borrow");
    if (Boolean(values.tick) === Boolean(values.apr))
      throw new Error("Provide exactly one of --tick and --apr");
    if (values.revolving && (side !== "lend" || values["blue-market"]))
      throw new Error("Revolving bids require wallet funding");
    if (values["blue-market"] && (side !== "lend" || !values.salt))
      throw new Error(
        "Blue funding requires sign lend with the salt from blue-supply",
      );
    const account = privateKeyToAccount(fixedHex(process.env.PRIVATE_KEY, 32));
    const [deployment, block] = await Promise.all([
      deploymentFor(reader),
      reader.getBlock(),
    ]);
    const { chainId } = deployment;
    const product = productConfig(deployment.product);
    const defaultTenor = 90 * Number(DAY);
    const marketTenor =
      requestedTenor ??
      (deployment.tenors.includes(defaultTenor)
        ? defaultTenor
        : deployment.tenors[0]);
    const marketTerms = await previewMarketTerms(
      reader,
      deployment.product,
      deployment.tradingMarketId,
      marketTenor,
      block.timestamp,
      block.number,
    );
    const tick = values.tick
      ? Number(uint(values.tick, 16))
      : deployment.network === "base" && deployment.supportsExactApr
        ? limitPriceCode(
            chainId,
            rawDecimal(values.apr ?? "", 16),
            marketTenor,
            marketTerms.tickSpacing,
            side === "lend",
            deployment.supportsExactApr,
          )
        : proposedTick(
            rawDecimal(values.apr ?? "", 16),
            marketTenor,
            marketTerms.tickSpacing,
          );
    if (values.tick && tick >= APR_FLAG)
      throw new Error("Use --apr to sign an APR quote");
    if (
      tick >= APR_FLAG &&
      (marketTerms.settlementFee || marketTerms.continuousFee)
    )
      throw new Error("APR settlement requires a zero-fee market.");
    const quote: Quote = {
      maker: account.address,
      buy: side === "lend",
      tenor: marketTenor,
      start: values.start ? uint(values.start, 64) : block.timestamp,
      expiry: block.timestamp + uint(values["expires-in"], 64),
      tick,
      maxAssets: uint(
        rawDecimal(values.cap ?? "", deployment.loanDecimals),
        128,
      ),
      continuousFeeCap: Number(
        uint(values["fee-cap"] ?? marketTerms.continuousFee, 32),
      ),
      allowedTaker: values["allowed-taker"]
        ? address(values["allowed-taker"])
        : zeroAddress,
      tradingMarketId: deployment.tradingMarketId,
      policyHash: deployment.policyHash,
      salt: values.salt
        ? fixedHex(values.salt, 32)
        : `0x${randomBytes(32).toString("hex")}`,
      collateralPerUnitWad:
        side === "borrow"
          ? uint(
              values["collateral-per-unit-wad"] ?? values["weth-per-unit-wad"],
              128,
            )
          : 0n,
      maxCollateral:
        side === "borrow"
          ? uint(values["max-collateral"] ?? values["max-weth"], 128)
          : 0n,
      revolving: values.revolving ?? false,
      lockCollateral: false,
      blueMarketId: values["blue-market"]
        ? fixedHex(values["blue-market"], 32)
        : NO_BLUE_MARKET,
    };
    if (values["blue-market"] && quote.blueMarketId === NO_BLUE_MARKET)
      throw new Error("Choose a nonzero Blue market ID");
    const signature = await account.signTypedData(
      typedQuote(chainId, product.address, quote),
    );
    const signed = { quote, signature };
    const id = await reader.readContract({
      ...product,
      functionName: "validateQuote",
      args: [quote, signature],
    });
    const [fundingCallback, fundingAssets] =
      quote.blueMarketId === NO_BLUE_MARKET
        ? [null, null]
        : await reader.readContract({
            ...product,
            functionName: "blueBidCapacity",
            args: [quote, block.timestamp],
          });
    if (values.out)
      await writeFile(values.out, `${json(signed, 2)}\n`, {
        flag: "wx",
        mode: 0o600,
      });
    output({
      id,
      chainId,
      product: product.address,
      ...signed,
      unitPrice: quotePrice(tick, marketTenor),
      indicatedAprWad:
        tick >= APR_FLAG
          ? BigInt(tick - APR_FLAG) * 10n ** 14n
          : indicatedApr(quotePrice(tick, marketTenor), marketTenor),
      fundingCallback,
      fundingAssets,
      budget:
        "Changing any signed term or salt creates a new budget. Cancel the previous quote to close its budget.",
      published: values.publish ? await api("/quotes", signed) : undefined,
    });
    return;
  }

  const writeRpc = profile
    ? profile.writeRpc
    : (process.env.WRITE_RPC_URL ?? "http://127.0.0.1:8545");
  if (!writeRpc)
    throw new Error("Set the profile’s writeRpcEnv to a local Anvil endpoint");
  const rpc = loopbackUrl(writeRpc);
  const client = clientFor(rpc);
  const [chainId, version] = await Promise.all([
    client.getChainId(),
    client.request({ method: "web3_clientVersion" }),
  ]);
  if (
    Object.values(networks).some((network) => network.chainId === chainId) ||
    !version.toLowerCase().includes("anvil")
  )
    throw new Error(
      "Writes require a local Anvil with an isolated signing chain ID",
    );
  const deployment = await deploymentFor(client);
  const product = productConfig(deployment.product);
  const { core } = deployment;
  const account = privateKeyToAccount(fixedHex(process.env.PRIVATE_KEY, 32));
  const wallet = createWalletClient({
    account,
    transport: http(rpc, { fetchOptions: { redirect: "error" } }),
  });
  const owner = account.address;
  const common = { address: core, abi: midnightAbi, account } as const;
  const report = async (hash: Hex) => output(await receiptInfo(client, hash));
  const fromBook = async (): Promise<SignedQuote> => {
    const result = (await api(`/quotes/${fixedHex(values.id, 32)}`)) as {
      id: Hex;
      signed: unknown;
    };
    const signed = parseSignedQuote(result.signed);
    if (
      signed.quote.tradingMarketId !== deployment.tradingMarketId ||
      signed.quote.policyHash !== deployment.policyHash ||
      digestQuote(chainId, product.address, signed.quote) !== result.id ||
      result.id !== fixedHex(values.id, 32)
    ) {
      throw new Error("Book returned a different quote or signing domain");
    }
    return signed;
  };

  if (command === "authorize") {
    await report(
      await wallet.writeContract({
        ...common,
        chain: null,
        functionName: "setIsAuthorized",
        args: [product.address, !values.revoke, owner],
      }),
    );
  } else if (command === "blue-supply" || command === "blue-withdraw") {
    const marketId = fixedHex(values["blue-market"], 32);
    const supplying = command === "blue-supply";
    const salt =
      supplying && values.salt === undefined
        ? (`0x${randomBytes(32).toString("hex")}` as Hex)
        : fixedHex(values.salt, 32);
    const all = !supplying && values.amount === "all";
    const assets = all ? 0n : uint(values.amount, 256);
    if (!all && assets === 0n)
      throw new Error("Choose a positive raw asset amount");
    const blue = { address: deployment.blue, abi: blueAbi } as const;
    const loan = {
      address: deployment.market.loanToken,
      abi: erc20Abi,
    } as const;
    const factory = {
      address: deployment.blueFactory,
      abi: blueFactoryAbi,
    } as const;
    const callbackFor = () =>
      client.readContract({
        ...factory,
        functionName: "callbackOf",
        args: [owner, salt],
      });
    const params = await readBlueMarket(
      client,
      blue.address,
      marketId,
      loan.address,
    );
    let callback = await callbackFor();
    if (supplying) {
      if (callback === zeroAddress) {
        await receiptInfo(
          client,
          await wallet.writeContract({
            ...factory,
            chain: null,
            functionName: "createBlueBuyCallback",
            args: [owner, salt],
          }),
        );
        callback = await callbackFor();
      }
      if (callback === zeroAddress)
        throw new Error("Blue callback creation failed");
      const approved = await client.readContract({
        ...loan,
        functionName: "allowance",
        args: [owner, blue.address],
      });
      if (approved < assets) {
        await receiptInfo(
          client,
          await wallet.writeContract({
            ...loan,
            chain: null,
            functionName: "approve",
            args: [blue.address, assets],
          }),
        );
      }
      const { request, result } = await client.simulateContract({
        ...blue,
        account,
        functionName: "supply",
        args: [params, assets, 0n, callback, "0x"],
      });
      if (result[1] === 0n)
        throw new Error("Supply would mint zero Blue shares");
      const receipt = await receiptInfo(
        client,
        await wallet.writeContract({ ...request, chain: null }),
      );
      output({ ...receipt, callback, salt, marketId });
    } else {
      if (callback === zeroAddress)
        throw new Error("No Blue callback for this maker and salt");
      const shares = all
        ? (
            await client.readContract({
              ...blue,
              functionName: "position",
              args: [marketId, callback],
            })
          )[0]
        : 0n;
      if (all && shares === 0n)
        throw new Error("The callback has no Blue supply shares");
      const { request } = await client.simulateContract({
        ...blue,
        account,
        functionName: "withdraw",
        args: [params, assets, shares, callback, owner],
      });
      const receipt = await receiptInfo(
        client,
        await wallet.writeContract({ ...request, chain: null }),
      );
      output({ ...receipt, callback, salt, marketId });
    }
  } else if (command === "approve") {
    const loanToken = deployment.market.loanToken;
    const name = values.token?.toLowerCase();
    let token =
      name === "loan" || name === deployment.loanSymbol.toLowerCase()
        ? loanToken
        : name === "collateral" || name === "weth"
          ? deployment.wrapped
          : undefined;
    if (name && isAddress(name)) {
      token = [
        loanToken,
        ...deployment.market.collateralParams.map(({ token }) => token),
      ].find((candidate) => candidate.toLowerCase() === name);
    }
    const spender =
      values.spender === "core"
        ? core
        : values.spender === "product"
          ? product.address
          : undefined;
    if (!token || !spender) throw new Error("Choose a token and spender");
    await report(
      await wallet.writeContract({
        address: token,
        abi: erc20Abi,
        chain: null,
        functionName: "approve",
        args: [spender, uint(values.amount, 256)],
      }),
    );
  } else if (command === "replenish") {
    const { quote } = await fromBook();
    if (!quote.revolving || quote.maker !== owner)
      throw new Error("Expected your revolving bid");
    await report(
      await wallet.writeContract({
        ...product,
        chain: null,
        functionName: "redeemAndReplenish",
        args: [quote, fixedHex(values.market, 32), uint(values.units, 128)],
      }),
    );
  } else if (command === "fill") {
    const { quote, signature } = await fromBook();
    const req = {
      units: uint(values.units, 128),
      assetLimit: uint(values.limit, 256),
      collateralIndex: Number(
        uint(values.index ?? (quote.buy ? deployment.wrappedIndex : 0), 8),
      ),
      collateralAssets: uint(values.collateral ?? "0", 128),
    };
    const actors = [quote.maker, owner, product.address, core];
    const before = await balances(client, actors, deployment);
    const { request } = await client.simulateContract({
      ...product,
      account,
      functionName: "fill",
      args: [quote, signature, req],
    });
    const hash = await wallet.writeContract({ ...request, chain: null });
    const result = await fillReport(client, hash, product.address, core);
    output({
      ...result,
      remaining: (
        await client.readContract({
          ...product,
          functionName: "quoteStatus",
          args: [quote],
          blockNumber: result.block,
        })
      )[3],
      balanceDeltas: deltas(
        before,
        await balances(client, actors, deployment, result.block),
        deployment,
      ),
    });
  } else if (command === "cancel") {
    const { quote } = await fromBook();
    if (quote.maker !== owner)
      throw new Error("Only the maker can cancel this quote");
    const id = digestQuote(chainId, product.address, quote);
    const group = await client.readContract({
      ...product,
      functionName: "quoteGroup",
      args: [id],
    });
    const hash = await wallet.writeContract({
      ...common,
      chain: null,
      functionName: "setConsumed",
      args: [group, CANCELLATION, owner],
    });
    output({
      ...(await receiptInfo(client, hash)),
      id,
      group,
      remaining: 0n,
      cancelled: true,
    });
  } else if (
    ["repay", "redeem", "withdraw-collateral", "liquidate"].includes(command)
  ) {
    const id = fixedHex(values.market, 32);
    const { market, callback, data } = await nativeInput(client, id, core);
    const borrower = command === "liquidate" ? address(values.user) : owner;
    const actors = [owner, borrower, core];
    const before = await balances(client, actors, deployment);
    const units = uint(values.units ?? "0", 128);
    let hash: Hex;
    if (command === "repay") {
      hash = await wallet.writeContract({
        ...common,
        chain: null,
        functionName: "repay",
        args: [market, uint(values.units, 128), owner, callback, data],
      });
    } else if (command === "redeem") {
      hash = await wallet.writeContract({
        ...common,
        chain: null,
        functionName: "withdraw",
        args: [market, uint(values.units, 128), owner, owner],
      });
    } else if (command === "withdraw-collateral") {
      hash = await wallet.writeContract({
        ...common,
        chain: null,
        functionName: "withdrawCollateral",
        args: [
          market,
          uint(values.index, 8),
          uint(values.amount, 128),
          owner,
          owner,
        ],
      });
    } else {
      const args = [
        market,
        uint(values.index ?? deployment.wrappedIndex, 8),
        uint(values.amount ?? "0", 128),
        units,
        borrower,
        !!values.post,
        owner,
        callback,
        data,
      ] as const;
      const simulation = await client.simulateContract({
        ...common,
        functionName: "liquidate",
        args,
      });
      if (!values.submit) {
        output({
          id,
          maturity: market.maturity,
          postMaturity: !!values.post,
          seizedAssets: simulation.result[0],
          repaidUnits: simulation.result[1],
        });
        return;
      }
      hash = await wallet.writeContract({ ...simulation.request, chain: null });
    }
    const result = await receiptInfo(client, hash);
    const nativeEvents = parseEventLogs({
      abi: midnightAbi,
      eventName: ["Repay", "Withdraw", "WithdrawCollateral", "Liquidate"],
      logs: result.receipt.logs.filter(
        (entry) => entry.address.toLowerCase() === core.toLowerCase(),
      ),
    });
    output({
      ...result,
      id,
      maturity: market.maturity,
      position: await position(client, id, borrower, result.block, core),
      nativeEvents: nativeEvents.map(({ args, eventName }) => ({
        eventName,
        args,
      })),
      balanceDeltas: deltas(
        before,
        await balances(client, actors, deployment, result.block),
        deployment,
      ),
    });
  } else {
    throw new Error(`Unknown command: ${command}`);
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  const message =
    error instanceof Error && "shortMessage" in error
      ? error.shortMessage
      : error instanceof Error
        ? error.message
        : String(error);
  console.error(message);
  process.exitCode = 1;
});
