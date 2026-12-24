import type { IncomingMessage, ServerResponse } from "node:http";
import {
  morphoGraphqlCache,
  MorphoGraphqlError,
  type MorphoGraphqlCache,
} from "./morpho-graphql.ts";

export async function serveMorphoGraphql(
  request: IncomingMessage,
  response: ServerResponse,
  cache: MorphoGraphqlCache = morphoGraphqlCache,
  chains?: number[],
) {
  response.setHeader("content-type", "application/json; charset=utf-8");
  response.setHeader("cache-control", "no-store");
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 16_384) throw new RangeError("Request body exceeds 16 KiB");
      chunks.push(chunk);
    }
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (chains && !chains.includes(payload?.variables?.chain))
      throw new RangeError("Chain is not configured");
    const result = await cache.read(payload);
    response.setHeader("x-morpho-cache", result.cache);
    response.writeHead(200);
    response.end(JSON.stringify(result.payload));
  } catch (error) {
    const status =
      error instanceof MorphoGraphqlError
        ? error.status
        : error instanceof RangeError || error instanceof SyntaxError
          ? 400
          : 503;
    if (error instanceof MorphoGraphqlError && error.retryAfter)
      response.setHeader("retry-after", error.retryAfter);
    response.writeHead(status);
    response.end(
      JSON.stringify({
        error:
          status === 503
            ? "Morpho API unavailable"
            : error instanceof Error
              ? error.message
              : "Invalid request",
      }),
    );
  }
}
