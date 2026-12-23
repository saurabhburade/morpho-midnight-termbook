import { startExpiryCleanup } from "./expiry-cleanup.ts";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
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
import { configuredProfiles } from "../../deployment-config.ts";
import { createMatcher, type Relay } from "./matching.ts";
import { Book } from "./book.ts";
import { walletReservations } from "./wallet-reservations.ts";
import { blueReservations } from "./blue-reservations.ts";
import { QuoteStore } from "./store.ts";
import { productHistory } from "./history.ts";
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
) {
  const cleanupInterval = Number(process.env.BOOK_CLEANUP_INTERVAL_MS ?? 60000);
  if (!Number.isSafeInteger(cleanupInterval) || cleanupInterval < 1)
    throw new RangeError("Invalid quote cleanup interval");
  const match = relay ? createMatcher(relay) : undefined;
  const books: ReadonlyMap<string, Book> =
    input instanceof Book ? new Map([["default", input]]) : input;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    try {
      if (request.method === "POST" && url.pathname === "/morpho/graphql") {
        await serveMorphoGraphql(request, response, graphql);
        return;
      }
      if (request.method === "GET" && url.pathname === "/deployments") {
        send(
          response,
          200,
          Array.from(books, ([id, { deployment }]) => ({
            id,
            network: deployment.network,
            chainId: deployment.chainId,
            canonicalChainId: networks[deployment.network].chainId,
            core: deployment.core,
            product: deployment.product,
            template: deployment.template,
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
          })),
        );
        return;
      }
      const id = url.searchParams.get("deployment");
      const book = id
        ? books.get(id)
        : books.size === 1
          ? books.values().next().value
          : undefined;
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
              [...books.values()],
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
          await walletReservations(book, [...books.values()], wallet, buy),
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
        try {
          const signed = parseSignedQuote(await body(request));
          const result = await book.publish(signed, [...books.values()]);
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
          await productHistory(book, tenor, window, process.env.INDEXER_URL),
        );
      } else if (request.method === "GET" && url.pathname === "/positions") {
        const wallet = address(url.searchParams.get("wallet"));
        send(response, 200, await book.positions(wallet));
      } else if (request.method === "GET" && url.pathname === "/book") {
        const tenor = Number(uint(url.searchParams.get("tenor"), 32));
        const template = fixedHex(
          url.searchParams.get("template") ?? book.deployment.template,
          32,
        );
        send(response, 200, await book.list(tenor, template));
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
      () => [...books.values()],
      cleanupInterval,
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
  const directory = process.env.BOOK_DIR ?? ".data/quotes";
  const profiles = await configuredProfiles();
  const books = new Map<string, Book>();
  if (profiles) {
    for (const profile of profiles) {
      const client = clientFor(profile.readRpc);
      const deployment = await readDeployment(client, profile);
      const domain = `${deployment.chainId}-${deployment.product.toLowerCase()}`;
      books.set(
        profile.id,
        new Book(
          client,
          deployment,
          new QuoteStore(join(directory, domain)),
          profile.fromBlock,
        ),
      );
    }
  } else {
    const product = address(process.env.PRODUCT_ADDRESS);
    const client = clientFor(
      process.env.READ_RPC_URL ?? "http://127.0.0.1:8545",
    );
    const deployment = await readDeployment(client, {
      network: "ethereum",
      chainId: await client.getChainId(),
      product,
    });
    books.set(
      "default",
      new Book(
        client,
        deployment,
        new QuoteStore(directory),
        BigInt(process.env.PRODUCT_FROM_BLOCK ?? fixture.blockNumber + 1),
      ),
    );
  }
  const server = createBookServer(books);
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(signal, () => server.close());
  server.listen(
    Number(process.env.BOOK_PORT ?? 8080),
    process.env.BOOK_HOST ?? "127.0.0.1",
    () =>
      console.log(
        `Quote book ready for ${Array.from(books.keys()).join(", ")}`,
      ),
  );
}
