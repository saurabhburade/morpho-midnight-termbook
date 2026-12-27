import {
  forkUpstream,
  readChainFile,
  resolveChains,
} from "../packages/sdk/src/chain-config.ts";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import {
  createTestClient,
  createWalletClient,
  erc20Abi,
  getAddress,
  http,
  parseAbi,
} from "viem";
import {
  RPC_READ_METHODS,
  validateReadRpcBatch,
} from "../packages/sdk/src/rpc-batch.ts";
import { forkResolver, fundToken } from "./fork-markets.mjs";
import { RejectedMatch } from "../apps/orderbook/src/matching.ts";
import { Book } from "../apps/orderbook/src/book.ts";
import { createBookServer } from "../apps/orderbook/src/server.ts";
import { QuoteStore } from "../apps/orderbook/src/store.ts";
import { seedForkHistory } from "../apps/cli/src/seed-history.ts";
import {
  networks,
  clientFor,
  json,
  productAbi,
  readDeployment,
} from "../packages/sdk/src/index.ts";

const network = process.env.FORK_NETWORK ?? "ethereum";
if (!["ethereum", "base"].includes(network))
  throw new Error("Unknown fork network");
const fixture = networks[network];
const {
  core: CORE,
  wrappedCollateral: WETH,
  market: { loanToken: USDC },
} = fixture;
const { url: upstream } = await forkUpstream(network);
const webPort = Number(process.env.WEB_PORT ?? 5173);
if (!Number.isInteger(webPort) || webPort < 1024 || webPort > 65535)
  throw new Error("Invalid WEB_PORT");
const gatewayListenPort = Number(process.env.FORK_API_PORT ?? 0);
if (
  !Number.isInteger(gatewayListenPort) ||
  gatewayListenPort < 0 ||
  gatewayListenPort > 65535
)
  throw new Error("Invalid FORK_API_PORT");
const host = "127.0.0.1";
const dir = await mkdtemp(join(tmpdir(), "midnight-web-"));
const ether = 10n ** 18n;
const dollar = 10n ** 6n;
const whale = "0x55FE002aefF02F77364de339a1292923A15844B8";
const chainId = network === "base" ? 31338 : 31337;
const children = [];
let gateway;
let stopping = false;

function launch(command, args, options) {
  const child = spawn(command, args, options);
  children.push(child);
  return child;
}

async function clean() {
  if (stopping) return;
  stopping = true;
  gateway?.close();
  for (const child of children) {
    if (child.exitCode === null) child.kill();
  }
  await rm(dir, { recursive: true, force: true });
}
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => void clean());
}

async function listen(server, port = 0) {
  server.listen(port, host);
  await once(server, "listening");
  return server.address().port;
}

async function freePort(port = 0) {
  const reservation = createServer();
  const available = await listen(reservation, port);
  await new Promise((resolve, reject) =>
    reservation.close((error) => (error ? reject(error) : resolve())),
  );
  return available;
}

function send(response, status, data) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(json(data));
}

async function body(request) {
  if (!request.headers["content-type"]?.startsWith("application/json"))
    throw new Error("Expected JSON");
  let result = "";
  for await (const chunk of request) {
    result += chunk;
    if (result.length > 1_048_576) throw new Error("Request exceeds limit");
  }
  return JSON.parse(result);
}

try {
  await freePort(webPort);

  const build = launch(
    "forge",
    ["build", "--root", "contracts", "--skip", "test"],
    { stdio: "inherit" },
  );
  const [built] = await once(build, "close");
  if (built !== 0) throw new Error("TermProduct build failed");
  const artifact = JSON.parse(
    await readFile("contracts/out/TermProduct.sol/TermProduct.json", "utf8"),
  );

  const rpcPort = await freePort();
  const rpc = `http://${host}:${rpcPort}`;
  launch(
    "anvil",
    [
      "--fork-url",
      upstream,
      "--fork-block-number",
      String(fixture.blockNumber),
      "--chain-id",
      String(chainId),
      "--host",
      host,
      "--port",
      String(rpcPort),
      "--hardfork",
      "osaka",
      "--silent",
    ],
    { stdio: "ignore" },
  );
  const client = clientFor(rpc);
  const connection = createWalletClient({
    transport: http(rpc, { retryCount: 0, timeout: 1000 }),
  });
  let accounts;
  for (let i = 0; i < 40; i++) {
    try {
      accounts = await connection.getAddresses();
      if (accounts.length >= 2) break;
    } catch {}
    await setTimeout(250);
  }
  const [tester, maker] = accounts ?? [];
  if (!tester || !maker || (await client.getChainId()) !== chainId)
    throw new Error("Isolated Anvil failed to start.");
  const anchored = await client.getBlock({
    blockNumber: BigInt(fixture.blockNumber),
  });
  if (anchored.hash !== fixture.blockHash)
    throw new Error("Anvil fork does not match the configured pin.");
  const test = createTestClient({ mode: "anvil", transport: http(rpc) });
  await test.setBlockTimestampInterval({ interval: 1 });
  const wallet = (account) =>
    createWalletClient({ account, transport: http(rpc) });
  const confirm = async (hash) => {
    const receipt = await client.waitForTransactionReceipt({
      hash,
      pollingInterval: 250,
    });
    if (receipt.status !== "success")
      throw new Error("Local development transaction reverted");
    return receipt;
  };
  async function fund(account, usdc, weth) {
    const token = { address: USDC, abi: erc20Abi };
    const wrapped = { address: WETH, abi: erc20Abi };
    const [ethBalance, usdcBalance, wethBalance] = await Promise.all([
      client.getBalance({ address: account }),
      client.readContract({
        ...token,
        functionName: "balanceOf",
        args: [account],
      }),
      client.readContract({
        ...wrapped,
        functionName: "balanceOf",
        args: [account],
      }),
    ]);
    if (ethBalance < 100n * ether + weth)
      await test.setBalance({ address: account, value: 100n * ether + weth });
    if (wethBalance < weth) {
      await confirm(
        await wallet(account).writeContract({
          chain: null,
          address: WETH,
          abi: parseAbi(["function deposit() payable"]),
          functionName: "deposit",
          value: weth - wethBalance,
        }),
      );
    }
    if (usdcBalance < usdc) {
      await test.setBalance({ address: whale, value: ether });
      await test.impersonateAccount({ address: whale });
      try {
        await confirm(
          await wallet(whale).writeContract({
            ...token,
            chain: null,
            functionName: "transfer",
            args: [account, usdc - usdcBalance],
          }),
        );
      } finally {
        await test.stopImpersonatingAccount({ address: whale });
      }
    }
    return { eth: await client.getBalance({ address: account }), usdc, weth };
  }

  const deployed = await confirm(
    await wallet(maker).deployContract({
      chain: null,
      abi: productAbi,
      bytecode: artifact.bytecode.object,
      args: [CORE, fixture.tenors, fixture.blueFactory],
    }),
  );
  if (!deployed.contractAddress)
    throw new Error("Anvil deployment did not return a contract address");
  const product = getAddress(deployed.contractAddress);
  const deployment = await readDeployment(client, {
    tradingMarketId: fixture.demoBlueMarket,
    chainId,
    product,
    network,
  });
  const ids =
    resolveChains(await readChainFile(), process.env, true).find(
      (row) => row.network === network,
    )?.blueMarketIds ?? [];
  const book = new Book(
    client,
    deployment,
    new QuoteStore(dir),
    deployed.blockNumber,
  );
  if (
    ids.includes(deployment.tradingMarketId) &&
    network === "ethereum" &&
    process.env.FORK_SEED_HISTORY !== "0"
  ) {
    console.log(
      "Creating signed quotes and executing timestamped fills on Anvil…",
    );
    const history = await seedForkHistory({
      rpc,
      // Seeding deliberately replays old chain timestamps. Keep live serving's
      // freshness window unchanged; the historical book shares only its store.
      book: new Book(
        client,
        deployment,
        book.store,
        deployed.blockNumber,
        (1n << 64n) - 1n,
      ),
      actors: accounts.slice(2, 6),
      fund,
      endTimestamp: process.env.FORK_HISTORY_END_TIMESTAMP
        ? BigInt(process.env.FORK_HISTORY_END_TIMESTAMP)
        : BigInt(Math.floor(Date.now() / 1000)) - 30n,
      steps: Number(process.env.FORK_HISTORY_STEPS ?? 12),
    });
    await mkdir("artifacts", { recursive: true });
    await writeFile("artifacts/fork-history.json", `${json(history, 2)}\n`);
    console.log(
      `Fork history ready: ${history.quoteCount} quotes, ${history.fillCount} fills. Receipts: artifacts/fork-history.json`,
    );
  }
  await test.removeBlockTimestampInterval();
  const wallClock = BigInt(Math.floor(Date.now() / 1000));
  if ((await client.getBlock()).timestamp < wallClock) {
    await test.setNextBlockTimestamp({ timestamp: wallClock });
    await test.mine({ blocks: 1 });
  }
  await test.setIntervalMining({ interval: 1 });
  const books = new Map(
    ids.includes(deployment.tradingMarketId)
      ? [[`anvil-${network}`, book]]
      : [],
  );
  const bookServer = createBookServer(
    books,
    async (selected, bid, ask, units) => {
      const relay = accounts[7];
      const { request } = await client
        .simulateContract({
          account: relay,
          address: selected.product,
          abi: productAbi,
          functionName: "matchQuotes",
          args: [bid.quote, bid.signature, ask.quote, ask.signature, units],
        })
        .catch((error) => {
          if (
            error.name === "ContractFunctionExecutionError" &&
            error.cause?.name === "ContractFunctionRevertedError"
          )
            throw new RejectedMatch(error.shortMessage);
          throw error;
        });
      const hash = await wallet(relay).writeContract({
        ...request,
        chain: null,
        gas: 2000000n,
      });
      await confirm(hash);
      return hash;
    },
  );
  const products = new Set([product]);
  const testers = [tester, accounts[6]].map((address) => getAddress(address));
  const readMethods = RPC_READ_METHODS;
  const targets = new Set(
    [product, USDC, WETH, CORE, deployment.blue, deployment.blueFactory].map(
      (x) => x.toLowerCase(),
    ),
  );
  for (const tradingMarketId of ids) {
    if (tradingMarketId === deployment.tradingMarketId) continue;
    const selected = await readDeployment(client, {
      chainId,
      product,
      network,
      tradingMarketId,
    });
    const id = "anvil-" + network + "-" + tradingMarketId;
    books.set(
      id,
      new Book(
        client,
        selected,
        new QuoteStore(join(dir, id)),
        deployed.blockNumber,
      ),
    );
    targets.add(selected.market.loanToken.toLowerCase());
    targets.add(selected.wrapped.toLowerCase());
  }
  const resolve = forkResolver({ books, pin: fixture });
  const faucets = new Map();
  gateway = createServer(async (request, response) => {
    const path = request.url?.split("?")[0];
    if (
      path !== "/dev/rpc" &&
      path !== "/dev/faucet" &&
      path !== "/dev/market"
    ) {
      bookServer.emit("request", request, response);
      return;
    }
    const origin = request.headers.origin;
    if (
      request.method !== "POST" ||
      (origin &&
        ![
          `http://127.0.0.1:${webPort}`,
          `http://localhost:${webPort}`,
        ].includes(origin))
    ) {
      send(response, 403, { error: "Local development endpoint" });
      return;
    }
    try {
      const payload = await body(request);
      if (path === "/dev/market") {
        send(response, 200, await resolve(payload));
        return;
      }
      if (path === "/dev/faucet") {
        const account = getAddress(payload.address);
        const d = books.get(payload.deployment)?.deployment;
        if (!testers.includes(account) || !d)
          throw new Error("Select an Anvil wallet and market.");
        const key = account + d.product + d.tradingMarketId;
        if (!faucets.has(key))
          faucets.set(
            key,
            (async () => {
              if (
                network === "ethereum" &&
                d.tradingMarketId === fixture.demoBlueMarket
              )
                return fund(account, 25_000n * dollar, 20n * ether);
              await fundToken(
                client,
                test,
                d.market.loanToken,
                account,
                25000n * 10n ** BigInt(d.loanDecimals),
              );
              await fundToken(
                client,
                test,
                d.wrapped,
                account,
                1000n * 10n ** BigInt(d.collateralDecimals),
              );
              return { funded: true };
            })().finally(() => faucets.delete(key)),
          );
        send(response, 200, await faucets.get(key));
        return;
      }
      if (Array.isArray(payload)) {
        validateReadRpcBatch(payload);
        const result = await fetch(rpc, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: json(payload),
          redirect: "error",
        });
        send(response, 200, await result.json());
        return;
      }
      const { id, method, params = [] } = payload;
      if (method === "eth_accounts" || method === "eth_requestAccounts") {
        send(response, 200, { jsonrpc: "2.0", id, result: testers });
        return;
      }
      if (method === "eth_sendTransaction") {
        const [transaction] = params;
        if (
          !testers.includes(getAddress(transaction.from)) ||
          !targets.has(transaction.to?.toLowerCase())
        )
          throw new Error(
            "Transaction is outside the local development wallet.",
          );
      } else if (method === "eth_signTypedData_v4") {
        const [signer, typed] = params;
        const { domain } = JSON.parse(typed);
        if (
          !testers.includes(getAddress(signer)) ||
          !products.has(getAddress(domain.verifyingContract)) ||
          BigInt(domain.chainId) !== BigInt(chainId)
        )
          throw new Error("Only local TermProduct quotes can be signed.");
      } else if (!readMethods.has(method)) {
        throw new Error("RPC method unavailable for the development wallet.");
      }
      const result = await fetch(rpc, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: json({ jsonrpc: "2.0", id, method, params }),
        redirect: "error",
      });
      send(response, 200, await result.json());
    } catch (error) {
      send(response, 400, {
        error:
          error instanceof Error
            ? error.message
            : "Invalid development request",
      });
    }
  });
  // The book server is dispatched through the gateway rather than listen().
  // Forward lifecycle events so expiry cleanup also runs in the fork stack.
  gateway.on("listening", () => bookServer.emit("listening"));
  gateway.on("close", () => bookServer.emit("close"));
  const gatewayPort = await listen(gateway, gatewayListenPort);
  console.log(
    `Local fork ready. Test wallet ${tester}. Use the faucet before your first fill.`,
  );
  console.log(
    `Indexer: ENVIO_CHAIN_ID=${chainId} ENVIO_RPC_URL=${rpc} ENVIO_PRODUCT_ADDRESS=${product} ENVIO_PRODUCT_FROM_BLOCK=${deployed.blockNumber}`,
  );
  console.log(`Fork quote API: http://${host}:${gatewayPort}`);
  if (process.env.FORK_API_ONLY === "1") {
    await once(gateway, "close");
  } else {
    const frontend = launch(
      "pnpm",
      ["--filter", "@midnight/web", "dev", "--port", String(webPort)],
      {
        stdio: "inherit",
        env: {
          ...process.env,
          BOOK_URL: `http://${host}:${gatewayPort}`,
          NEXT_PUBLIC_ANVIL_WALLET: "1",
          NEXT_PUBLIC_FORK_NETWORK: network,
          NEXT_DIST_DIR: `.data/fork-ui-${webPort}/.next`,
        },
      },
    );
    const [status] = await once(frontend, "close");
    if (status && !stopping) process.exitCode = status;
  }
} catch (error) {
  console.error(String(error).replaceAll(upstream, "[archive RPC]"));
  process.exitCode = 1;
} finally {
  await clean();
}
