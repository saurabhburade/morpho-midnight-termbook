import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { pathToFileURL } from "node:url";
import {
  TEMPLATE,
  address,
  clientFor,
  fixedHex,
  fixture,
  json,
  parseSignedQuote,
  uint,
} from "../../../packages/sdk/src/index.ts";
import { Book } from "./book.ts";
import { QuoteStore } from "./store.ts";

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

export function createBookServer(book: Book) {
  return createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    try {
      if (request.method === "POST" && url.pathname === "/quotes") {
        try {
          const result = await book.publish(
            parseSignedQuote(await body(request)),
          );
          send(response, result.created ? 201 : 200, result);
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
      } else if (request.method === "GET" && url.pathname === "/book") {
        const tenor = Number(uint(url.searchParams.get("tenor"), 32));
        const template = fixedHex(
          url.searchParams.get("template") ?? TEMPLATE,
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
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const product = address(process.env.PRODUCT_ADDRESS);
  const client = clientFor(process.env.READ_RPC_URL ?? "http://127.0.0.1:8545");
  const store = new QuoteStore(process.env.BOOK_DIR ?? ".data/quotes");
  const book = new Book(
    client,
    product,
    store,
    BigInt(process.env.PRODUCT_FROM_BLOCK ?? fixture.blockNumber + 1),
  );
  createBookServer(book).listen(
    Number(process.env.BOOK_PORT ?? 8080),
    process.env.BOOK_HOST ?? "127.0.0.1",
    () => console.log(`Quote book for ${product} is ready`),
  );
}
