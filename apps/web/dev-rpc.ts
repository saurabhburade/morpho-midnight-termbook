import { validateReadRpcBatch } from "../../packages/sdk/src/rpc-batch.ts";

async function readPayload(request: Request): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (request.body) {
    for await (const chunk of request.body.values()) {
      size += chunk.length;
      if (size > 1_048_576) throw new RangeError("RPC request exceeds 1 MiB");
      chunks.push(chunk);
    }
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function reply(status: number, body: unknown) {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store" },
  });
}

// Keep existing forks usable after a frontend-only reload. New gateways accept
// native read batches; older gateways receive the same validated reads singly.
export function createDevRpcProxy(
  target: string,
  fetcher: typeof fetch = (...args) => fetch(...args),
) {
  let supportsBatch: boolean | undefined;
  return async (request: Request, options?: { forwardOrigin: boolean }) => {
    try {
      const payload = await readPayload(request);
      const origin =
        options?.forwardOrigin === false ? null : request.headers.get("origin");
      const forward = async (body: unknown) => {
        const upstream = await fetcher(new URL("/dev/rpc", target), {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(origin ? { origin } : {}),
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
        return reply(result.status, result.body);
      }
      validateReadRpcBatch(payload);
      if (supportsBatch !== false) {
        const result = await forward(payload);
        if (Array.isArray(result.body)) {
          supportsBatch = true;
          return reply(result.status, result.body);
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
      return reply(200, results);
    } catch (error) {
      const invalid =
        error instanceof SyntaxError || error instanceof RangeError;
      return reply(invalid ? 400 : 502, {
        error:
          invalid && error instanceof Error
            ? error.message
            : "Development RPC unavailable",
      });
    }
  };
}
