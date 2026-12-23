import type { IncomingMessage, ServerResponse } from "node:http";
import { validateReadRpcBatch } from "../../packages/sdk/src/rpc-batch.ts";

// Keep existing forks usable after a frontend-only reload. New gateways accept
// native read batches; older gateways receive the same validated reads singly.
export function createDevRpcProxy(
  target: string,
  fetcher: typeof fetch = (...args) => fetch(...args),
) {
  let supportsBatch: boolean | undefined;
  return async (request: IncomingMessage, response: ServerResponse) => {
    response.setHeader("content-type", "application/json; charset=utf-8");
    response.setHeader("cache-control", "no-store");
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > 1_048_576) throw new RangeError("RPC request exceeds 1 MiB");
        chunks.push(chunk);
      }
      const payload: unknown = JSON.parse(
        Buffer.concat(chunks).toString("utf8"),
      );
      const forward = async (body: unknown) => {
        const upstream = await fetcher(new URL("/dev/rpc", target), {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(request.headers.origin
              ? { origin: request.headers.origin }
              : {}),
          },
          body: JSON.stringify(body),
          redirect: "error",
          signal: AbortSignal.timeout(30_000),
        });
        return {
          status: upstream.status,
          body: (await upstream.json()) as unknown,
        };
      };
      if (!Array.isArray(payload)) {
        // Preserve the gateway's existing signer, target and origin checks for
        // single wallet requests. Transactions are never put into a batch.
        const result = await forward(payload);
        response.writeHead(result.status);
        response.end(JSON.stringify(result.body));
        return;
      }
      validateReadRpcBatch(payload);
      if (supportsBatch !== false) {
        const result = await forward(payload);
        if (Array.isArray(result.body)) {
          supportsBatch = true;
          response.writeHead(result.status);
          response.end(JSON.stringify(result.body));
          return;
        }
        if (result.status !== 400)
          throw new Error("RPC gateway rejected the batch");
        supportsBatch = false;
      }
      const results = await Promise.all(
        payload.map(async (call) => {
          const result = await forward(call);
          if (result.status !== 200) {
            const body = result.body as { error?: unknown } | null;
            return {
              jsonrpc: "2.0",
              id: call.id,
              error: {
                code: -32000,
                message:
                  typeof body?.error === "string"
                    ? body.error
                    : "RPC gateway rejected a read",
              },
            };
          }
          return result.body;
        }),
      );
      response.writeHead(200);
      response.end(JSON.stringify(results));
    } catch (error) {
      const invalid =
        error instanceof SyntaxError || error instanceof RangeError;
      response.writeHead(invalid ? 400 : 502);
      response.end(
        JSON.stringify({
          error:
            invalid && error instanceof Error
              ? error.message
              : "Development RPC unavailable",
        }),
      );
    }
  };
}
