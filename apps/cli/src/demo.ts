import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Hex,
  createTestClient,
  createWalletClient,
  erc20Abi,
  http,
  parseAbi,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { Book } from "../../orderbook/src/book.ts";
import { createBookServer } from "../../orderbook/src/server.ts";
import { QuoteStore } from "../../orderbook/src/store.ts";
import {
  CORE,
  DAY,
  USDC,
  WETH,
  address,
  clientFor,
  fixture,
  fixedHex,
  json,
  loopbackUrl,
  midnightAbi,
  parseSignedQuote,
  position,
  productAbi,
  productConfig,
  previewMarketTerms,
  readDeployment,
  settle,
  unitsForBidPayment,
} from "../../../packages/sdk/src/index.ts";
import { receiptInfo } from "./commands.ts";
import {
  SETTER,
  compareNative,
  validSetterBytecode,
} from "./native-benchmark.ts";

const rpc = loopbackUrl(process.env.WRITE_RPC_URL ?? "");
const client = clientFor(rpc);
const test = createTestClient({ mode: "anvil", transport: http(rpc) });
const mnemonic = "test test test test test test test test test test test junk";
const [maker, borrower1, borrower2, askMaker, askTaker, liquidator] =
  Array.from({ length: 6 }, (_, addressIndex) =>
    mnemonicToAccount(mnemonic, { addressIndex }),
  );
type Actor = typeof maker;
const whale = "0x55FE002aefF02F77364de339a1292923A15844B8";
const artifact = JSON.parse(
  await readFile(
    process.env.TERM_PRODUCT_ARTIFACT ??
      "contracts/out/TermProduct.sol/TermProduct.json",
    "utf8",
  ),
) as {
  bytecode: { object: Hex };
};
const dollar = 1_000_000n;
const ether = 10n ** 18n;
const tenor = 90 * Number(DAY);
const tick = 4300;
const pin = BigInt(fixture.blockTimestamp);
assert.equal(
  await client.getChainId(),
  31337,
  "Demo requires the isolated signing domain",
);
const summary: Record<string, unknown> = {};
const gas: Record<string, { gasUsed: string; calldataBytes: number }> = {};
const directory = await mkdtemp(join(tmpdir(), "midnight-book-"));
const outputDir = process.env.DEMO_ARTIFACT_DIR ?? "artifacts/demo";
await mkdir(outputDir, { recursive: true });

const wallet = (account: Actor) =>
  createWalletClient({ account, transport: http(rpc) });
async function at(timestamp: bigint) {
  await test.setNextBlockTimestamp({ timestamp });
}
function log(name: string, payload: unknown) {
  summary[name] = payload;
  console.log(name, json(payload));
}
function measured(
  label: string,
  info: { gasUsed: bigint | string; calldataBytes: number },
) {
  gas[label] = {
    gasUsed: String(info.gasUsed),
    calldataBytes: info.calldataBytes,
  };
}

try {
  for (const actor of [
    maker,
    borrower1,
    borrower2,
    askMaker,
    askTaker,
    liquidator,
  ]) {
    await test.setBalance({ address: actor.address, value: 1_000n * ether });
  }
  await test.setBlockTimestampInterval({ interval: 1 });
  await at(pin + 1n);
  const deploy = await wallet(maker).deployContract({
    chain: null,
    abi: productAbi,
    bytecode: artifact.bytecode.object,
    args: [CORE, fixture.tenors, address(fixture.blueFactory)],
  });
  const deployment = await receiptInfo(client, deploy);
  const product = deployment.receipt.contractAddress;
  assert(product);
  measured("product deployment", deployment);
  log("deployment", deployment);
  const store = new QuoteStore(directory);
  const marketDeployment = await readDeployment(client, {
    network: "ethereum",
    tradingMarketId: fixedHex(fixture.demoBlueMarket, 32),
    chainId: 31337,
    product,
  });
  // This isolated historical replay advances Anvil time explicitly, independent of wall time.
  const book = new Book(
    client,
    marketDeployment,
    store,
    deployment.block,
    (1n << 64n) - 1n,
  );
  const server = createBookServer(book).listen(0, "127.0.0.1");
  await once(server, "listening");
  const listening = server.address();
  if (!listening || typeof listening === "string")
    throw new Error("Book did not bind");
  const cliEnv = {
    ...process.env,
    READ_RPC_URL: rpc,
    WRITE_RPC_URL: rpc,
    PRODUCT_ADDRESS: product,
    BOOK_URL: `http://127.0.0.1:${listening.port}`,
    TERM_DEPLOYMENTS_FILE: "",
  };

  async function cli(
    actor: Actor | null,
    args: (string | bigint | number)[],
    human = false,
  ) {
    const child = spawn(
      process.execPath,
      [
        "apps/cli/src/cli.ts",
        ...args.map(String),
        "--trading-market",
        fixture.demoBlueMarket,
        ...(human ? [] : ["--json"]),
      ],
      {
        env: {
          ...cliEnv,
          PRIVATE_KEY: actor
            ? `0x${Buffer.from(actor.getHdKey().privateKey ?? []).toString("hex")}`
            : "",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "";
    let errors = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      errors += chunk;
    });
    const [code] = await once(child, "close");
    if (code !== 0) throw new Error(`CLI ${args[0]} failed: ${errors.trim()}`);
    if (human) return output;
    return JSON.parse(output);
  }

  try {
    // Real USDC comes from an impersonated holder on this fork. WETH is wrapped local test ether.
    console.log(
      "Funding local actors with forked USDC and wrapped test ether.",
    );
    await test.setBalance({ address: whale, value: ether });
    await test.impersonateAccount({ address: whale });
    const funding = createWalletClient({
      account: whale,
      transport: http(rpc),
    });
    for (const [actor, amount] of [
      [maker, 150_000n],
      [borrower1, 5_000n],
      [askTaker, 20_000n],
      [liquidator, 100_000n],
    ] as const) {
      const hash = await funding.writeContract({
        chain: null,
        address: USDC,
        abi: erc20Abi,
        functionName: "transfer",
        args: [actor.address, amount * dollar],
        gas: 100_000n,
      });
      await receiptInfo(client, hash);
    }
    await test.stopImpersonatingAccount({ address: whale });
    console.log("USDC transfers confirmed.");
    for (const actor of [borrower1, borrower2, askMaker]) {
      await receiptInfo(
        client,
        await wallet(actor).writeContract({
          chain: null,
          address: WETH,
          abi: parseAbi(["function deposit() payable"]),
          functionName: "deposit",
          value: 120n * ether,
        }),
      );
    }
    for (const [i, actor] of [
      maker,
      borrower1,
      borrower2,
      askMaker,
      askTaker,
    ].entries()) {
      measured(`authorization actor ${i}`, await cli(actor, ["authorize"]));
    }
    console.log("WETH deposits and product authorizations confirmed.");
    for (const [actor, token, spender, amount] of [
      [maker, "usdc", "core", 101_000n * dollar],
      [borrower1, "weth", "product", 65n * ether],
      [borrower2, "weth", "product", 60n * ether],
      [askMaker, "weth", "product", 10n * ether],
      [askTaker, "usdc", "product", 5_000n * dollar],
    ] as const) {
      measured(
        `approve ${token} to ${spender} for ${actor.address}`,
        await cli(actor, [
          "approve",
          "--token",
          token,
          "--spender",
          spender,
          "--amount",
          amount,
        ]),
      );
    }

    const salt = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
    console.log("Token approvals confirmed. Publishing signed quotes.");
    const bidFile = join(directory, "bid.json");
    const bid = await cli(maker, [
      "sign",
      "lend",
      "--tenor",
      90,
      "--cap",
      100000,
      "--expires-in",
      21600,
      "--tick",
      tick,
      "--salt",
      salt(1),
      "--out",
      bidFile,
      "--publish",
    ]);
    const ask = await cli(askMaker, [
      "sign",
      "borrow",
      "--tenor",
      90,
      "--cap",
      7000,
      "--expires-in",
      21600,
      "--tick",
      tick + 4,
      "--weth-per-unit-wad",
      10n ** 27n,
      "--max-weth",
      10n * ether,
      "--salt",
      salt(2),
      "--publish",
    ]);
    assert.equal(BigInt(bid.quote.expiry) - BigInt(bid.quote.start), 21600n);
    const signedBook = await cli(null, ["book", "--tenor", 90]);
    assert.equal(signedBook[0].bids[0].status, "active");
    assert.equal(signedBook[0].asks[0].status, "active");
    log("openingBook", signedBook);
    const future = await cli(maker, [
      "sign",
      "lend",
      "--tenor",
      30,
      "--cap",
      1000,
      "--expires-in",
      3600,
      "--start",
      (await client.getBlock()).timestamp + 60n,
      "--tick",
      tick + 4,
      "--salt",
      salt(11),
      "--publish",
    ]);
    // Admission requires funding. Revoke only after publication to exercise live status.
    await cli(liquidator, [
      "approve",
      "--token",
      "usdc",
      "--spender",
      "core",
      "--amount",
      1000n * dollar,
    ]);
    const unbacked = await cli(liquidator, [
      "sign",
      "lend",
      "--tenor",
      180,
      "--cap",
      1000,
      "--expires-in",
      3600,
      "--tick",
      tick,
      "--salt",
      salt(12),
      "--publish",
    ]);
    await cli(liquidator, [
      "approve",
      "--token",
      "usdc",
      "--spender",
      "core",
      "--amount",
      0,
    ]);
    const books = await cli(null, ["book"]);
    assert.deepEqual(
      books.map(({ tenor }: { tenor: number }) => tenor),
      fixture.tenors,
    );
    assert.equal(books[0].bids[0].id, future.id);
    assert.equal(books[0].bids[0].status, "future");
    assert.equal(books[2].bids[0].id, unbacked.id);
    assert.equal(books[2].bids[0].status, "currently unfillable");
    log("tenorBooks", books);
    console.log(await cli(null, ["book", "--tenor", 90], true));

    const terms = await previewMarketTerms(
      client,
      product,
      marketDeployment.tradingMarketId,
      tenor,
      (await client.getBlock()).timestamp,
    );
    assert.equal(terms.initialized, false);
    assert.equal(
      await client.readContract({
        address: CORE,
        abi: midnightAbi,
        functionName: "tickSpacing",
        args: [terms.marketId],
      }),
      0,
      "A pricing preview must leave the fork state unchanged",
    );
    const askUnits = 4000n * dollar;
    const askMax = settle(
      false,
      tick + 4,
      terms.settlementFee,
      askUnits,
    ).buyerAssets;
    const askFill = await cli(askTaker, [
      "fill",
      "--id",
      ask.id,
      "--units",
      askUnits,
      "--limit",
      askMax,
    ]);
    assert(BigInt(askFill.remaining) > 0n);
    assert.equal(askFill.positions[0].debt, String(askUnits));
    assert.equal(askFill.positions[1].rawCredit, String(askUnits));
    measured("borrow ask partial first-market fill", askFill);
    log("borrowAskFill", askFill);

    const fillBid = async (
      actor: Actor,
      amount: bigint,
      collateral: bigint,
    ) => {
      const units = unitsForBidPayment(amount * dollar, tick);
      const min = settle(true, tick, terms.settlementFee, units).sellerAssets;
      return cli(actor, [
        "fill",
        "--id",
        bid.id,
        "--units",
        units,
        "--limit",
        min,
        "--collateral",
        collateral,
      ]);
    };
    const first = await fillBid(borrower1, 40_000n, 65n * ether);
    const repost = await cli(null, ["publish", "--file", bidFile]);
    assert.equal(repost.created, false);
    const afterFirst = await cli(null, ["quote", "--id", bid.id]);
    assert.equal(afterFirst.state.status, "partially filled");
    assert.equal(afterFirst.state.remaining, String(60_000n * dollar));
    log("repostAfterPartial", { repost, state: afterFirst.state });
    await at(BigInt(bid.quote.start) + 5n * 3600n);
    const second = await fillBid(borrower2, 35_000n, 60n * ether);
    assert.equal(first.remaining, String(60_000n * dollar));
    assert.equal(second.remaining, String(25_000n * dollar));
    assert.equal(first.event.group, second.event.group);
    assert.notEqual(first.event.marketId, second.event.marketId);
    for (const [name, result, payment] of [
      ["lendBidFill1", first, 40_000n],
      ["lendBidFill2", second, 35_000n],
    ] as const) {
      assert.equal(
        BigInt(result.event.maturity),
        BigInt(result.timestamp) + BigInt(tenor),
      );
      assert.equal(result.event.buyerAssets, String(payment * dollar));
      assert.equal(result.positions[0].rawCredit, result.event.units);
      assert.equal(result.positions[1].debt, result.event.units);
      measured(name, result);
      log(name, result);
      console.log(
        `Bid remaining after ${name}: ${BigInt(result.remaining) / dollar} USDC`,
      );
    }

    const indexed = await cli(null, ["quote", "--id", bid.id]);
    assert.deepEqual(
      indexed.fills.map((f: { marketId: Hex }) => f.marketId),
      [first.event.marketId, second.event.marketId],
    );
    log("indexedBid", indexed);
    await at(BigInt(bid.quote.expiry) + 1n);
    await test.mine({ blocks: 1 });
    const expired = await cli(null, ["quote", "--id", bid.id]);
    assert.equal(expired.state.status, "expired");
    assert.equal(expired.state.estimatedUnits, "0");
    log("afterExpiry", expired.state);
    console.log("Bid residual after expiry: 25,000 USDC, unfillable.");

    const firstMarket = first.event.marketId as Hex;
    const secondMarket = second.event.marketId as Hex;
    const firstMaturity = BigInt(first.event.maturity);
    const secondMaturity = BigInt(second.event.maturity);
    const life = (functionName: "approve", actor: Actor, units: bigint) =>
      cli(actor, [
        functionName,
        "--token",
        "usdc",
        "--spender",
        "core",
        "--amount",
        units,
      ]);
    measured(
      "repayer approval",
      await life("approve", borrower1, BigInt(first.event.units)),
    );
    await at(firstMaturity);
    const repaid = await cli(borrower1, [
      "repay",
      "--market",
      firstMarket,
      "--units",
      first.event.units,
    ]);
    assert.equal(repaid.position.debt, "0");
    measured("repay", repaid);
    log("repaymentAtMaturity", repaid);
    const redeemed = await cli(maker, [
      "redeem",
      "--market",
      firstMarket,
      "--units",
      first.event.units,
    ]);
    assert.equal(redeemed.position.credit, "0");
    measured("redeem", redeemed);
    log("lenderRedemption", redeemed);
    const withdrawn = await cli(borrower1, [
      "withdraw-collateral",
      "--market",
      firstMarket,
      "--index",
      0,
      "--amount",
      65n * ether,
    ]);
    measured("collateral withdrawal", withdrawn);
    log("releasedCollateral", withdrawn);

    measured(
      "liquidator approval",
      await life("approve", liquidator, BigInt(second.event.units)),
    );
    const [firstBefore, healthy] = await Promise.all([
      position(client, firstMarket, maker.address),
      position(client, secondMarket, borrower2.address),
    ]);
    assert(healthy.healthy && healthy.debt > 0n);
    await at(secondMaturity);
    await test.mine({ blocks: 1 });
    const liquidationArgs = [
      "liquidate",
      "--market",
      secondMarket,
      "--user",
      borrower2.address,
      "--units",
      healthy.debt,
      "--index",
      0,
      "--post",
    ];
    await assert.rejects(
      cli(liquidator, liquidationArgs),
      /NotLiquidatable|reverted/,
    );
    log(
      "healthyAtExactMaturity",
      await position(client, secondMarket, borrower2.address),
    );
    await at(secondMaturity + 1n);
    await test.mine({ blocks: 1 });
    log("overdueLiquidationSimulation", await cli(liquidator, liquidationArgs));
    const liquidated = await cli(liquidator, [...liquidationArgs, "--submit"]);
    assert.equal(liquidated.position.debt, "0");
    measured("post-maturity liquidation", liquidated);
    log("overdueLiquidationReceipt", liquidated);
    assert.deepEqual(
      await position(client, firstMarket, maker.address),
      firstBefore,
    );
    log("maturityIsolation", {
      firstMarket,
      firstMaturity,
      secondMarket,
      secondMaturity,
      firstUnchanged: true,
      secondLender: await position(client, secondMarket, maker.address),
      nativeFees: await client.readContract({
        address: CORE,
        abi: midnightAbi,
        functionName: "claimableSettlementFee",
        args: [USDC],
      }),
    });
    const askCancel = await cli(askMaker, ["cancel", "--id", ask.id]);
    measured("quote cancellation", askCancel);
    const restarted = new Book(
      client,
      marketDeployment,
      new QuoteStore(directory),
      deployment.block,
    );
    const recovered = await restarted.get(ask.id);
    assert.equal(recovered?.state.status, "cancelled");
    assert.equal(recovered?.fills.length, 1);
    log("cancelledAskAfterBookRestart", recovered);
    // The replay advanced past maturity. Expired quotes leave the active list but retain digest lookup.
    assert.equal((await cli(null, ["book", "--tenor", 30]))[0].bids.length, 0);
    assert.equal((await restarted.get(future.id))?.state.status, "expired");

    assert(validSetterBytecode(await client.getCode({ address: SETTER })));
    for (const actor of [maker, askMaker]) {
      measured(
        `native ratifier authorization ${actor.address}`,
        await receiptInfo(
          client,
          await wallet(actor).writeContract({
            chain: null,
            address: CORE,
            abi: midnightAbi,
            functionName: "setIsAuthorized",
            args: [SETTER, true, actor.address],
          }),
        ),
      );
    }
    for (const [actor, token, spender, amount] of [
      [maker, "usdc", "core", 50_000n * dollar],
      [borrower1, "weth", "core", 40n * ether],
      [borrower1, "weth", "product", 40n * ether],
      [askMaker, "weth", "core", 40n * ether],
      [askMaker, "weth", "product", 40n * ether],
      [askTaker, "usdc", "core", 20_000n * dollar],
      [askTaker, "usdc", "product", 20_000n * dollar],
    ] as const) {
      await cli(actor, [
        "approve",
        "--token",
        token,
        "--spender",
        spender,
        "--amount",
        amount,
      ]);
    }
    for (const [i, buy, initialized] of [
      [3, true, false],
      [4, true, true],
      [5, false, false],
      [6, false, true],
    ] as const) {
      const source = buy ? maker : askMaker;
      const taker = buy ? borrower1 : askTaker;
      const quoted = await cli(source, [
        "sign",
        buy ? "lend" : "borrow",
        "--tenor",
        90,
        "--cap",
        initialized ? 7000 : 4000,
        "--expires-in",
        3600,
        "--tick",
        6744,
        "--salt",
        salt(i),
        ...(buy
          ? []
          : ["--weth-per-unit-wad", 10n ** 27n, "--max-weth", 8n * ether]),
      ]);
      const label = `${buy ? "bid" : "ask"} ${initialized ? "preinitialized maturity partial" : "first maturity full"}`;
      const comparison = await compareNative({
        rpc,
        client,
        product,
        signed: parseSignedQuote(quoted),
        maker: source,
        taker,
        units: 4000n * dollar,
        collateral: 5n * ether,
        initialized,
      });
      measured(`${label} product`, comparison.productFill);
      measured(`${label} native supply`, comparison.nativeCollateral);
      measured(`${label} native take`, comparison.nativeTake);
      measured(
        `${label} native ratification setup`,
        comparison.nativeRatificationSetup,
      );
      log(label, comparison);
    }
    const invalid = parseSignedQuote(
      await cli(maker, [
        "sign",
        "lend",
        "--tenor",
        90,
        "--cap",
        4000,
        "--expires-in",
        3600,
        "--tick",
        tick,
        "--salt",
        salt(8),
      ]),
    );
    const rejected = await receiptInfo(
      client,
      await wallet(borrower1).writeContract({
        ...productConfig(product),
        chain: null,
        gas: 1_000_000n,
        functionName: "fill",
        args: [
          invalid.quote,
          invalid.signature,
          {
            units: 4_000n * dollar,
            assetLimit: 4_000n * dollar,
            collateralIndex: 0,
            collateralAssets: 5n * ether,
          },
        ],
      }),
      "reverted",
    );
    assert.equal(rejected.receipt.logs.length, 0);
    measured("reverted price-bound fill", rejected);
    log("revertedPriceBoundFill", rejected);

    await cli(borrower2, [
      "approve",
      "--token",
      "weth",
      "--spender",
      "product",
      "--amount",
      5n * ether,
    ]);
    const race = await cli(maker, [
      "sign",
      "lend",
      "--tenor",
      90,
      "--cap",
      4000,
      "--expires-in",
      3600,
      "--tick",
      6744,
      "--salt",
      salt(13),
      "--publish",
    ]);
    const signedRace = parseSignedQuote(race);
    await test.setAutomine(false);
    try {
      const fillArgs = [
        signedRace.quote,
        signedRace.signature,
        {
          units: 4_000n * dollar,
          assetLimit: 4_000n * dollar,
          collateralIndex: 0,
          collateralAssets: 5n * ether,
        },
      ] as const;
      const hashes: Hex[] = [];
      for (const actor of [borrower1, borrower2]) {
        hashes.push(
          await wallet(actor).writeContract({
            ...productConfig(product),
            chain: null,
            gas: 1_000_000n,
            functionName: "fill",
            args: fillArgs,
          }),
        );
      }
      await test.mine({ blocks: 1 });
      const receipts = await Promise.all(
        hashes.map((hash) => client.getTransactionReceipt({ hash })),
      );
      assert.equal(receipts[0].blockNumber, receipts[1].blockNumber);
      assert.deepEqual(receipts.map(({ status }) => status).sort(), [
        "reverted",
        "success",
      ]);
      assert.equal(
        receipts.find(({ status }) => status === "reverted")?.logs.length,
        0,
      );
      const exhausted = await cli(null, ["quote", "--id", race.id]);
      assert.equal(exhausted.state.status, "exhausted");
      assert.equal(exhausted.state.remaining, "0");
      assert.equal(exhausted.fills.length, 1);
      log("competingSameBlockFills", { receipts, exhausted });
    } finally {
      await test.setAutomine(true);
    }

    const blueMarket = fixture.demoBlueMarket;
    const supplied = await cli(maker, [
      "blue-supply",
      "--blue-market",
      blueMarket,
      "--amount",
      5_001n * dollar, // Allow for rounding down when minting Blue shares.
      "--salt",
      `0x${"b1".repeat(32)}`,
    ]);
    const blueBid = await cli(maker, [
      "sign",
      "lend",
      "--tenor",
      90,
      "--cap",
      5_000,
      "--tick",
      tick,
      "--expires-in",
      3 * 86400,
      "--blue-market",
      blueMarket,
      "--salt",
      supplied.salt,
      "--publish",
    ]);
    assert.equal(blueBid.fundingCallback, supplied.callback);
    const blueQuotePath = ["quote", "--id", blueBid.id];
    const blueBefore = await cli(null, blueQuotePath);
    assert.equal(blueBefore.state.status, "active");
    assert.equal(blueBefore.state.fundingSource, "blue");
    const blueBlock = await client.getBlock();
    await at(blueBlock.timestamp + DAY);
    await test.mine({ blocks: 1 });
    const earning = await cli(null, blueQuotePath);
    assert(BigInt(earning.state.funding) > BigInt(blueBefore.state.funding));
    const blueFill = await cli(borrower1, [
      "fill",
      "--id",
      blueBid.id,
      "--units",
      2_000n * dollar,
      "--limit",
      1,
      "--collateral",
      4n * ether,
    ]);
    assert.equal(
      blueFill.balanceDeltas.find(
        ({ actor }: { actor: string }) => actor === maker.address,
      ).usdc,
      "0",
    );
    assert.equal(blueFill.positions[0].rawCredit, blueFill.event.units);
    assert.equal(blueFill.positions[1].debt, blueFill.event.units);
    const blueAfter = await cli(null, blueQuotePath);
    assert.equal(blueAfter.state.status, "partially filled");
    assert(BigInt(blueAfter.state.funding) > 0n);
    assert.equal(blueAfter.state.fundingCallback, supplied.callback);
    const blueCancel = await cli(maker, ["cancel", "--id", blueBid.id]);
    assert.equal((await cli(null, blueQuotePath)).state.status, "cancelled");
    const blueWithdraw = await cli(maker, [
      "blue-withdraw",
      "--blue-market",
      blueMarket,
      "--salt",
      supplied.salt,
      "--amount",
      "all",
    ]);
    assert.equal((await cli(null, blueQuotePath)).state.funding, "0");
    measured("Blue supply", supplied);
    measured("Blue funded bid fill", blueFill);
    measured("Blue bid cancellation", blueCancel);
    measured("Blue funding withdrawal", blueWithdraw);
    log("blueFundedBid", {
      callback: supplied.callback,
      before: blueBefore.state,
      accrued: earning.state,
      fill: blueFill,
      remaining: blueAfter.state,
      withdrawal: blueWithdraw,
    });

    log("gasUsed", gas);
    await writeFile(join(outputDir, "replay.json"), `${json(summary, 2)}\n`);
    console.log(
      "Reaching maturity does not transfer funds or liquidate a borrower automatically. Lenders can redeem to the extent the market has withdrawable liquidity from repayments or liquidations, after fees and losses. A liquidator must send a transaction. Post-maturity liquidation starts strictly after maturity for outstanding debt regardless of health, and the incentive ramps over one hour. Health-based liquidation remains available whenever the position is unhealthy.",
    );
  } finally {
    server.close();
    await once(server, "close");
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
