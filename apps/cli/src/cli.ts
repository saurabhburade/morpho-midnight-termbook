import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import {
  type Hex,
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
  CANCELLATION,
  CORE,
  DAY,
  TEMPLATE,
  USDC,
  WETH,
  type Quote,
  type SignedQuote,
  address,
  clientFor,
  digestQuote,
  fixedHex,
  indicatedApr,
  json,
  loopbackUrl,
  midnightAbi,
  parseSignedQuote,
  position,
  productConfig,
  proposedTick,
  tickPrice,
  typedQuote,
  uint,
} from "../../../packages/sdk/src/index.ts";
import {
  balances,
  deltas,
  fillReport,
  nativeInput,
  receiptInfo,
} from "./commands.ts";

const usage = `pnpm cli <command> [options]
  sign lend|borrow --tenor 90 --cap USDC --expires-in SECONDS --tick TICK [--start UNIX] [--allowed-taker ADDRESS]
      Use --apr PERCENT instead of --tick for a proposed grid price.
      Borrow requires --weth-per-unit-wad INTEGER and --max-weth WEI. Use --publish to post the signature.
  publish --file PATH
  book [--tenor DAYS] [--json]
  quote --id DIGEST [--json]
  authorize [--revoke]
  approve --token usdc|weth --spender core|product --amount RAW_UNITS
  fill --id DIGEST --units RAW_UNITS --limit RAW_ASSETS [--collateral WEI] [--index 1]
  cancel --id DIGEST
  position --market ID --user ADDRESS
  repay|redeem --market ID --units RAW_UNITS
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
  allowedTaker: string;
};
type WireBook = {
  snapshot: { blockNumber: string; timestamp: string; stale: boolean };
  tenor: number;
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
    `\n${book.tenor / 86400} days  |  block ${blockNumber}  |  ${date(timestamp)}${stale ? " (stale)" : ""}  |  maturity = execution time + tenor`,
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
          "Remaining USDC": formatUnits(BigInt(q.remaining), 6),
          "Est. units": q.estimatedUnits,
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
    "APR uses the quoted unit price and simple 365-day annualization, before settlement fees, continuous fees and per-fill rounding. Sizes are indicative and shared wallet balances are uncommitted.",
  );
}

export function bookApi(
  base = process.env.BOOK_URL ?? "http://127.0.0.1:8080",
) {
  return async (path: string, payload?: unknown): Promise<unknown> => {
    const result = await fetch(
      new URL(path, base),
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
      cap: { type: "string" },
      "expires-in": { type: "string" },
      start: { type: "string" },
      tick: { type: "string" },
      apr: { type: "string" },
      "fee-cap": { type: "string" },
      "weth-per-unit-wad": { type: "string" },
      "max-weth": { type: "string" },
      "allowed-taker": { type: "string" },
      salt: { type: "string" },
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

  const api = bookApi();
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
    process.env.READ_RPC_URL ??
    process.env.WRITE_RPC_URL ??
    "http://127.0.0.1:8545";
  const reader = clientFor(readRpc);
  if (command === "position") {
    const id = fixedHex(values.market, 32);
    const block = await reader.getBlock();
    const state = await position(
      reader,
      id,
      address(values.user),
      block.number,
    );
    output({
      ...state,
      timestamp: block.timestamp,
      maturity: state.market.maturity,
      overdue: block.timestamp > state.market.maturity,
    });
    return;
  }
  const product = productConfig(address(process.env.PRODUCT_ADDRESS));
  const marketTenor = Number(uint(uint(values.tenor ?? "90", 32) * DAY, 32));
  if (command === "book") {
    const tenors = values.tenor
      ? [marketTenor]
      : await reader.readContract({ ...product, functionName: "tenors" });
    const books = await Promise.all(
      tenors.map(
        (tenor) =>
          api(`/book?tenor=${tenor}&template=${TEMPLATE}`) as Promise<WireBook>,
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
    const account = privateKeyToAccount(fixedHex(process.env.PRIVATE_KEY, 32));
    const [chainId, block] = await Promise.all([
      reader.getChainId(),
      reader.getBlock(),
    ]);
    const marketTerms = await reader.readContract({
      ...product,
      functionName: "marketTerms",
      args: [marketTenor, block.timestamp],
    });
    const tick = values.tick
      ? Number(uint(values.tick, 16))
      : proposedTick(
          rawDecimal(values.apr ?? "", 16),
          marketTenor,
          marketTerms.tickSpacing,
        );
    const quote: Quote = {
      maker: account.address,
      buy: side === "lend",
      tenor: marketTenor,
      start: values.start ? uint(values.start, 64) : block.timestamp,
      expiry: block.timestamp + uint(values["expires-in"], 64),
      tick,
      maxAssets: uint(rawDecimal(values.cap ?? "", 6), 128),
      continuousFeeCap: Number(
        uint(values["fee-cap"] ?? marketTerms.continuousFee, 32),
      ),
      allowedTaker: values["allowed-taker"]
        ? address(values["allowed-taker"])
        : zeroAddress,
      templateCommitment: await reader.readContract({
        ...product,
        functionName: "templateCommitment",
      }),
      salt: values.salt
        ? fixedHex(values.salt, 32)
        : `0x${randomBytes(32).toString("hex")}`,
      wethPerUnitWad:
        side === "borrow" ? uint(values["weth-per-unit-wad"], 128) : 0n,
      maxWeth: side === "borrow" ? uint(values["max-weth"], 128) : 0n,
    };
    const signature = await account.signTypedData(
      typedQuote(chainId, product.address, quote),
    );
    const signed = { quote, signature };
    const id = await reader.readContract({
      ...product,
      functionName: "validateQuote",
      args: [quote, signature],
    });
    if (values.out)
      await writeFile(values.out, `${json(signed, 2)}\n`, {
        flag: "wx",
        mode: 0o600,
      });
    output({
      id,
      ...signed,
      unitPrice: tickPrice(tick),
      indicatedAprWad: indicatedApr(tickPrice(tick), marketTenor),
      budget:
        "Changing any signed term or salt creates a new budget. Cancel the previous quote to close its budget.",
      published: values.publish ? await api("/quotes", signed) : undefined,
    });
    return;
  }

  const rpc = loopbackUrl(process.env.WRITE_RPC_URL ?? "http://127.0.0.1:8545");
  const client = clientFor(rpc);
  const [chainId, version] = await Promise.all([
    client.getChainId(),
    client.request({ method: "web3_clientVersion" }),
  ]);
  if (chainId === 1 || !version.toLowerCase().includes("anvil"))
    throw new Error(
      "Writes require a local Anvil with an isolated signing chain ID",
    );
  const account = privateKeyToAccount(fixedHex(process.env.PRIVATE_KEY, 32));
  const wallet = createWalletClient({
    account,
    transport: http(rpc, { fetchOptions: { redirect: "error" } }),
  });
  const owner = account.address;
  const common = { address: CORE, abi: midnightAbi, account } as const;
  const report = async (hash: Hex) => output(await receiptInfo(client, hash));
  const fromBook = async (): Promise<SignedQuote> => {
    const result = (await api(`/quotes/${fixedHex(values.id, 32)}`)) as {
      id: Hex;
      signed: unknown;
    };
    const signed = parseSignedQuote(result.signed);
    if (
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
  } else if (command === "approve") {
    const token =
      values.token === "usdc"
        ? USDC
        : values.token === "weth"
          ? WETH
          : undefined;
    const spender =
      values.spender === "core"
        ? CORE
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
  } else if (command === "fill") {
    const { quote, signature } = await fromBook();
    const req = {
      units: uint(values.units, 128),
      assetLimit: uint(values.limit, 256),
      collateralIndex: Number(uint(values.index ?? (quote.buy ? "1" : "0"), 8)),
      collateralAssets: uint(values.collateral ?? "0", 128),
    };
    const actors = [quote.maker, owner, product.address, CORE];
    const before = await balances(client, actors);
    const { request } = await client.simulateContract({
      ...product,
      account,
      functionName: "fill",
      args: [quote, signature, req],
    });
    const hash = await wallet.writeContract({ ...request, chain: null });
    const result = await fillReport(client, hash, product.address);
    output({
      ...result,
      remaining: quote.maxAssets - result.consumed,
      balanceDeltas: deltas(
        before,
        await balances(client, actors, result.block),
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
    const { market, callback, data } = await nativeInput(client, id);
    const borrower = command === "liquidate" ? address(values.user) : owner;
    const actors = [owner, borrower, CORE];
    const before = await balances(client, actors);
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
        uint(values.index ?? "1", 8),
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
        (entry) => entry.address.toLowerCase() === CORE.toLowerCase(),
      ),
    });
    output({
      ...result,
      id,
      maturity: market.maturity,
      position: await position(client, id, borrower, result.block),
      nativeEvents: nativeEvents.map(({ args, eventName }) => ({
        eventName,
        args,
      })),
      balanceDeltas: deltas(
        before,
        await balances(client, actors, result.block),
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
