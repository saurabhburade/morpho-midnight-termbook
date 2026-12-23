import { createServer } from "node:http";
import { expect, test, vi } from "vitest";
import { createDevRpcProxy } from "../dev-rpc";

const calls = [
  { jsonrpc: "2.0", id: 1, method: "eth_chainId" },
  { jsonrpc: "2.0", id: 2, method: "eth_blockNumber" },
];
const answer = (id: number) => ({
  jsonrpc: "2.0",
  id,
  result: id === 1 ? "0x7a69" : "0x64",
});

async function proxyTest(
  fetcher: typeof fetch,
  action: (url: string) => Promise<void>,
) {
  const serve = createDevRpcProxy("http://gateway.test", fetcher);
  const server = createServer((request, response) => {
    void serve(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const bound = server.address();
    if (!bound || typeof bound === "string") throw new Error("Missing port");
    await action(`http://127.0.0.1:${bound.port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}
const options = (payload: unknown) => ({
  method: "POST",
  headers: {
    "content-type": "application/json",
    origin: "http://127.0.0.1:5173",
  },
  body: JSON.stringify(payload),
});

test("native gateway batches are forwarded once with origin intact", async () => {
  const upstream = vi.fn(async (_url: unknown, init?: RequestInit) => {
    expect((init?.headers as Record<string, string> | undefined)?.origin).toBe(
      "http://127.0.0.1:5173",
    );
    expect(JSON.parse(String(init?.body))).toEqual(calls);
    return Response.json(calls.map(({ id }) => answer(id)));
  });
  await proxyTest(upstream, async (url) => {
    const response = await fetch(url, options(calls));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(calls.map(({ id }) => answer(id)));
  });
  expect(upstream).toHaveBeenCalledTimes(1);
});

test("existing single-request gateways support batches without restarting the fork", async () => {
  const upstream = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const payload = JSON.parse(String(init?.body));
    return Array.isArray(payload)
      ? Response.json({ error: "RPC method unavailable" }, { status: 400 })
      : Response.json(answer(payload.id));
  });
  await proxyTest(upstream, async (url) => {
    for (let i = 0; i < 2; i++) {
      const response = await fetch(url, options(calls));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(calls.map(({ id }) => answer(id)));
    }
  });
  expect(upstream).toHaveBeenCalledTimes(5); // one capability probe, then four reads
});

test("a mixed batch is rejected before any wallet action reaches the gateway", async () => {
  const upstream = vi.fn();
  await proxyTest(upstream, async (url) => {
    expect(
      (
        await fetch(
          url,
          options([
            ...calls,
            { jsonrpc: "2.0", id: 3, method: "eth_sendTransaction" },
          ]),
        )
      ).status,
    ).toBe(400);
  });
  expect(upstream).not.toHaveBeenCalled();
});

test("single wallet requests retain gateway authorization errors", async () => {
  const upstream = vi.fn(async () =>
    Response.json({ error: "Local development endpoint" }, { status: 403 }),
  );
  await proxyTest(upstream, async (url) => {
    const response = await fetch(
      url,
      options({ jsonrpc: "2.0", id: 3, method: "eth_sendTransaction" }),
    );
    expect(response.status).toBe(403);
  });
  expect(upstream).toHaveBeenCalledTimes(1);
});

test("one legacy read failure does not discard successful batch results", async () => {
  const upstream = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const payload = JSON.parse(String(init?.body));
    if (Array.isArray(payload))
      return Response.json(
        { error: "RPC method unavailable" },
        { status: 400 },
      );
    return payload.id === 1
      ? Response.json(answer(1))
      : Response.json({ error: "Read failed" }, { status: 400 });
  });
  await proxyTest(upstream, async (url) => {
    const response = await fetch(url, options(calls));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      answer(1),
      {
        jsonrpc: "2.0",
        id: 2,
        error: { code: -32000, message: "Read failed" },
      },
    ]);
  });
});
