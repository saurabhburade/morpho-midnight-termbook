import { livePositions } from "./live-positions.ts";
import { hostedBooks, type HostedOptions } from "./hosted.ts";
import { startExpiryCleanup } from "./expiry-cleanup.ts";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  POLICY_HASH,
  address,
  clientFor,
  fixedHex,
  fixture,
  json,
  networks,
  parseSignedQuote,
  readDeployment,
  uint,
} from "../../../packages/sdk/src/index.ts";
import { configuredProfiles, listedIds } from "../../deployment-config.ts";
import { createMatcher, type Relay } from "./matching.ts";
import { Book } from "./book.ts";
import { walletReservations } from "./wallet-reservations.ts";
import { blueFundingSources, blueReservations } from "./blue-reservations.ts";
import { QuoteStore } from "./store.ts";
import { productChart, productHistory } from "./history.ts";
import {
  morphoGraphqlCache,
  type MorphoGraphqlCache,
} from "./morpho-graphql.ts";
import { serveMorphoGraphql } from "./morpho-graphql-http.ts";

async function body(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 16_384) throw new RangeError("Request body exceeds 16 KiB");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

function send(response: ServerResponse, status: number, payload: unknown) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(json(payload));
}

export function createBookServer(
  input: Book | ReadonlyMap<string, Book>,
  relay?: Relay,
  graphql: MorphoGraphqlCache = morphoGraphqlCache,
  hosted?: HostedOptions,
  retired: Book[] = hosted?.retired ?? [],
) {
  const cleanupInterval = Number(process.env.BOOK_CLEANUP_INTERVAL_MS ?? 60000);
  if (!Number.isSafeInteger(cleanupInterval) || cleanupInterval < 1)
    throw new RangeError("Invalid quote cleanup interval");
  const match = relay ? createMatcher(relay) : undefined;
  const books: ReadonlyMap<string, Book> =
    input instanceof Book ? new Map([["default", input]]) : input;
  const fundingBooks = () => [...books.values(), ...retired];
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://localhost");
      if (hosted && request.headers.origin) {
        if (request.headers.origin !== hosted.origin)
          return send(response, 403, { error: "Origin not allowed" });
        response.setHeader("Access-Control-Allow-Origin", hosted.origin);
        response.setHeader("Vary", "Origin");
        response.setHeader("Access-Control-Allow-Headers", "Content-Type");
        response.setHeader(
          "Access-Control-Allow-Methods",
          "GET, POST, OPTIONS",
        );
        if (request.method === "OPTIONS") {
          response.writeHead(204);
          response.end();
          return;
        }
      }
      if (request.method === "GET" && url.pathname === "/health")
        return send(response, 200, { ok: true });
      if (request.method === "POST" && url.pathname === "/morpho/graphql") {
        await serveMorphoGraphql(
          request,
          response,
          graphql,
          hosted?.chains.map((c) => c.chainId),
        );
        return;
      }
      const chainId = url.searchParams.has("chainId")
        ? Number(uint(url.searchParams.get("chainId"), 53))
        : undefined;
      const chains = hosted?.chains.filter(
        (c) => chainId === undefined || c.chainId === chainId,
      );
      if (chains && !chains.length)
        throw new RangeError("Chain is not configured");
      if (request.method === "GET" && url.pathname === "/chains" && chains)
        return send(response, 200, chains);
      if (
        request.method === "GET" &&
        url.pathname === "/blue-funding-sources"
      ) {
        if (chainId === undefined) throw new RangeError("Choose a chainId");
        const wallet = address(url.searchParams.get("wallet"));
        return send(response, 200, {
          chainId,
          sources: await blueFundingSources(fundingBooks(), chainId, wallet),
        });
      }
      if (request.method === "GET" && url.pathname === "/deployments") {
        const deployments = Array.from(books, ([id, { deployment }]) => ({
          id,
          network: deployment.network,
          chainId: deployment.chainId,
          blueMarketId: deployment.tradingMarketId,
          tradingMarketId: deployment.tradingMarketId,
          canonicalChainId: networks[deployment.network].chainId,
          core: deployment.core,
          product: deployment.product,
          policyHash: deployment.policyHash,
          supportsExactApr: deployment.supportsExactApr,
          lltv: deployment.market.collateralParams[0].lltv,
          oracle: deployment.market.collateralParams[0].oracle,
          tenors: deployment.tenors,
          loanToken: deployment.market.loanToken,
          loanSymbol: deployment.loanSymbol,
          loanDecimals: deployment.loanDecimals,
          collateralSymbol: deployment.collateralSymbol,
          collateralDecimals: deployment.collateralDecimals,
          wrappedCollateral: deployment.wrapped,
          wrappedCollateralIndex: deployment.wrappedIndex,
          bidFunding: "wallet",
          bidFundingModes: ["wallet", "blue"],
        })).filter((d) => chainId === undefined || d.chainId === chainId);
        send(
          response,
          200,
          chains && url.searchParams.get("includeChains") === "1"
            ? { chains, deployments }
            : deployments,
        );
        return;
      }
      const id = url.searchParams.get("deployment");
      const market = url.searchParams.has("tradingMarketId")
        ? fixedHex(url.searchParams.get("tradingMarketId"), 32)
        : undefined;
      const explicit = id ? books.get(id) : undefined;
      const selected = explicit
        ? chains?.find((c) => c.chainId === explicit.deployment.chainId)
        : (chains?.find((c) => c.network === id) ??
          (id === null && chains?.length === 1 ? chains[0] : undefined));
      if (chains && !selected)
        throw new RangeError("Choose a configured chain or deployment");
      const scopedChain = selected?.chainId ?? chainId;
      const candidates = [...books.values()].filter(
        (b) =>
          (scopedChain === undefined || b.deployment.chainId === scopedChain) &&
          (!market || b.deployment.tradingMarketId === market),
      );
      if (explicit && !candidates.includes(explicit))
        throw new RangeError("Deployment market mismatch");
      const positions =
        request.method === "GET" && url.pathname === "/positions" && selected;
      if (!explicit && candidates.length > 1 && !positions)
        throw new RangeError("Choose a tradingMarketId or deployment");
      const book = explicit ?? (id && !selected ? undefined : candidates[0]);
      if (book && chainId !== undefined && book.deployment.chainId !== chainId)
        throw new RangeError("Deployment chain mismatch");
      if (selected && request.method === "GET" && url.pathname === "/positions")
        return send(
          response,
          200,
          await livePositions(
            selected.chainId,
            address(url.searchParams.get("wallet")),
            book ??
              hosted?.positionSources?.get(selected.chainId) ??
              hosted?.retired?.find(
                (b) => b.deployment.chainId === selected.chainId,
              ),
          ),
        );
      // Delisting stops publication and matching. A maker can still retrieve a live signed quote by digest.
      if (
        !book &&
        market &&
        scopedChain !== undefined &&
        request.method === "GET" &&
        url.pathname.startsWith("/quotes/")
      ) {
        const previous = retired.find(
          (b) =>
            b.deployment.chainId === scopedChain &&
            b.deployment.tradingMarketId === market,
        );
        if (previous) {
          const value = await previous.get(
            fixedHex(url.pathname.slice("/quotes/".length), 32),
          );
          return send(
            response,
            value ? 200 : 404,
            value ? { ...value, listed: false } : { error: "Unknown quote" },
          );
        }
      }
      if (selected && !book)
        return send(response, 404, {
          error: "No listed product book for this selection",
        });
      if (!book)
        throw new RangeError("Choose a deployment from GET /deployments");
      if (request.method === "GET" && url.pathname === "/reserved") {
        const wallet = address(url.searchParams.get("wallet"));
        const side = url.searchParams.get("side");
        if (side !== "bid" && side !== "ask")
          throw new RangeError("Expected side bid or ask");
        const buy = side === "bid";
        const funding = url.searchParams.get("funding") ?? "wallet";
        if (funding !== "wallet" && funding !== "blue")
          throw new RangeError("Expected funding wallet or blue");
        if (funding === "blue") {
          if (!buy) throw new RangeError("Blue funding requires a bid");
          const market = fixedHex(url.searchParams.get("blueMarket"), 32);
          const salt = url.searchParams.get("salt");
          const tenor = url.searchParams.get("tenor");
          send(
            response,
            200,
            await blueReservations(
              book,
              fundingBooks(),
              wallet,
              market,
              salt === null ? undefined : fixedHex(salt, 32),
              tenor === null ? undefined : Number(uint(tenor, 32)),
            ),
          );
          return;
        }
        send(
          response,
          200,
          await walletReservations(book, fundingBooks(), wallet, buy),
        );
        return;
      }
      if (request.method === "GET" && url.pathname === "/fill-review") {
        send(
          response,
          200,
          await book.reviewFill(
            fixedHex(url.searchParams.get("id"), 32),
            address(url.searchParams.get("taker")),
            uint(url.searchParams.get("units"), 128),
            uint(url.searchParams.get("assets"), 128),
          ),
        );
        return;
      }
      if (request.method === "POST" && url.pathname === "/quotes") {
        let parsed = false;
        try {
          const signed = parseSignedQuote(await body(request));
          parsed = true;
          const result = await book.publish(signed, fundingBooks());
          // A failed match never rolls back publication or invites a duplicate signature.
          const matching =
            match && result.created
              ? await match(book, result.id, signed).catch((error) => {
                  console.warn(
                    "Automatic settlement interrupted",
                    result.id,
                    error instanceof Error ? error.name : "unknown",
                  );
                  return { hashes: [], failed: true };
                })
              : undefined;
          send(response, result.created ? 201 : 200, { ...result, matching });
        } catch (error) {
          if (hosted)
            return send(
              response,
              !parsed ||
                error instanceof RangeError ||
                error instanceof SyntaxError
                ? 400
                : 503,
              { error: "Quote rejected or validation unavailable" },
            );
          const message =
            error instanceof Error && "shortMessage" in error
              ? String(error.shortMessage).split("\n")[0]
              : undefined;
          send(response, 400, {
            error:
              message ??
              (error instanceof Error ? error.message : "Invalid quote"),
          });
        }
      } else if (
        request.method === "GET" &&
        url.pathname.startsWith("/quotes/")
      ) {
        const id = fixedHex(url.pathname.slice("/quotes/".length), 32);
        const result = await book.get(id);
        if (result) send(response, 200, result);
        else send(response, 404, { error: "Unknown quote" });
      } else if (request.method === "GET" && url.pathname === "/history") {
        const tenor = Number(uint(url.searchParams.get("tenor"), 32));
        const window = Number(
          uint(url.searchParams.get("window") ?? "14400", 32),
        );
        send(
          response,
          200,
          url.searchParams.has("interval")
            ? await productChart(
                book,
                tenor,
                window,
                Number(uint(url.searchParams.get("interval"), 32)),
              )
            : await productHistory(
                book,
                tenor,
                window,
                book.indexerUrl ?? process.env.INDEXER_URL,
              ),
        );
      } else if (request.method === "GET" && url.pathname === "/positions") {
        const wallet = address(url.searchParams.get("wallet"));
        send(
          response,
          200,
          book.deployment.chainId === 8453 || book.deployment.chainId === 1
            ? await livePositions(book.deployment.chainId, wallet, book)
            : await book.positions(wallet),
        );
      } else if (request.method === "GET" && url.pathname === "/book") {
        const tenor = Number(uint(url.searchParams.get("tenor"), 32));
        const policyHash = fixedHex(
          url.searchParams.get("policyHash") ?? book.deployment.policyHash,
          32,
        );
        send(response, 200, await book.list(tenor, policyHash));
      } else {
        send(response, 404, { error: "Unknown endpoint" });
      }
    } catch (error) {
      if (
        error instanceof RangeError ||
        (error instanceof Error && error.message.startsWith("Expected "))
      ) {
        send(response, 400, { error: error.message });
      } else {
        send(response, 503, { error: "Chain or quote store unavailable" });
      }
    }
  });
  let stopCleanup: (() => Promise<void>) | undefined;
  server.on("listening", () => {
    stopCleanup = startExpiryCleanup(
      fundingBooks,
      cleanupInterval,
      hosted ? () => console.warn("Quote cleanup unavailable") : undefined,
    );
  });
  server.on("close", () => {
    void stopCleanup?.();
  });
  return server;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  let hosted: Awaited<ReturnType<typeof hostedBooks>> | undefined;
  if (process.env.BOOK_MODE === "base" || process.env.BOOK_MODE === "hosted") {
    try {
      hosted = await hostedBooks();
    } catch (error) {
      console.error(
        "Hosted startup failed",
        error instanceof Error &&
          /^(Missing [A-Z_]+$|Invalid [A-Z_]+$|WEB_ORIGIN must|Expected deployed product)/.test(
            error.message,
          )
          ? error.message
          : "Check RPC, product, Blue market, indexer and Turso configuration",
      );
      process.exit(1);
    }
  } else if (process.env.BOOK_MODE)
    throw new Error("Set BOOK_MODE=hosted for hosted persistence");
  const directory = process.env.BOOK_DIR ?? ".data/quotes";
  const profiles = hosted ? undefined : await configuredProfiles();
  const books = hosted?.books ?? new Map<string, Book>();
  const retired = hosted?.retired ?? [];
  if (!hosted) {
    const sessions = profiles ?? [
      {
        id: "default",
        network: "ethereum" as const,
        chainId: undefined,
        product: address(process.env.PRODUCT_ADDRESS),
        readRpc: process.env.READ_RPC_URL ?? "http://127.0.0.1:8545",
        fromBlock: BigInt(
          process.env.PRODUCT_FROM_BLOCK ?? fixture.blockNumber + 1,
        ),
      },
    ];
    const entries = await readdir(directory, { withFileTypes: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      },
    );
    for (const profile of sessions) {
      const client = clientFor(profile.readRpc);
      const chainId = profile.chainId ?? (await client.getChainId());
      const prefix = `${chainId}-${profile.product.toLowerCase()}-v4-`;
      const suffix = "-" + POLICY_HASH;
      const listed = await listedIds(profile.network);
      const prior = entries
        .filter(
          (e) =>
            e.isDirectory() &&
            e.name.startsWith(prefix) &&
            e.name.endsWith(suffix),
        )
        .map((e) => e.name.slice(prefix.length, -suffix.length))
        .filter((v) => /^0x[a-f0-9]{64}$/.test(v))
        .map((v) => fixedHex(v, 32));
      const { timestamp } = await client.getBlock();
      for (const tradingMarketId of new Set([...listed, ...prior])) {
        const store = new QuoteStore(
          join(directory, prefix + tradingMarketId + suffix),
        );
        await store.restoreUnexpired(timestamp);
        if (
          !listed.includes(tradingMarketId) &&
          !(await store.active(timestamp)).length
        )
          continue;
        const deployment = await readDeployment(client, {
          ...profile,
          chainId,
          tradingMarketId,
        });
        const book = new Book(client, deployment, store, profile.fromBlock);
        if (listed.includes(tradingMarketId))
          books.set(profile.id + "-" + tradingMarketId, book);
        else retired.push(book);
      }
    }
  }
  const server = createBookServer(books, undefined, undefined, hosted, retired);
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(signal, () => server.close());
  server.listen(
    Number(process.env.BOOK_PORT ?? 8080),
    process.env.BOOK_HOST ?? "127.0.0.1",
    () =>
      console.log(
        `Quote book ready for ${Array.from(books.keys()).join(", ") || "public markets only"}`,
      ),
  );
}
