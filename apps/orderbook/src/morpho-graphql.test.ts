import { expect, test, vi } from "vitest";
import {
  BLUE_MARKETS_QUERY,
  MORPHO_GRAPHQL_CACHE_MS,
} from "../../../packages/sdk/src/morpho-graphql.ts";
import { MorphoGraphqlCache } from "./morpho-graphql.ts";
import { createBookServer } from "./server.ts";

const input = (chain = 1, skip = 0) => ({
  query: BLUE_MARKETS_QUERY,
  variables: { chain, skip },
});
const payload = (version = 1) => ({
  data: { markets: { items: [{ version }], pageInfo: { countTotal: 1 } } },
});
const success = (version = 1) => Response.json(payload(version));

test("identical requests share one upstream call and stay cached for exactly five minutes", async () => {
  let now = 1000;
  const fetcher = vi.fn(async (..._args: Parameters<typeof fetch>) =>
    success(),
  );
  const cache = new MorphoGraphqlCache(fetcher, () => now);
  const simultaneous = await Promise.all(
    Array.from({ length: 100 }, () => cache.read(input())),
  );
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(
    simultaneous.every((result) => result.payload === simultaneous[0].payload),
  ).toBe(true);
  expect(fetcher.mock.calls[0]?.[0]).toBe("https://api.morpho.org/graphql");
  now += MORPHO_GRAPHQL_CACHE_MS - 1;
  expect((await cache.read(input())).cache).toBe("hit");
  expect(fetcher).toHaveBeenCalledTimes(1);
  now += 1;
  await Promise.all(Array.from({ length: 100 }, () => cache.read(input())));
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test("chains and pagination variables have separate cache entries", async () => {
  const fetcher = vi.fn(async () => success());
  const cache = new MorphoGraphqlCache(fetcher);
  await Promise.all([
    cache.read(input()),
    cache.read(input(8453)),
    cache.read(input(1, 500)),
  ]);
  expect(fetcher).toHaveBeenCalledTimes(3);
  await cache.read(input(1, 500));
  expect(fetcher).toHaveBeenCalledTimes(3);
});

test("failed refreshes preserve good data, back off, and can recover", async () => {
  let now = 1000;
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(success())
    .mockRejectedValueOnce(new Error("Network unavailable"))
    .mockResolvedValueOnce(success(2));
  const cache = new MorphoGraphqlCache(fetcher, () => now);
  await cache.read(input());
  now += MORPHO_GRAPHQL_CACHE_MS;
  expect(await cache.read(input())).toMatchObject({
    cache: "stale",
    payload: payload(),
  });
  now += 29_999;
  expect((await cache.read(input())).cache).toBe("stale");
  expect(fetcher).toHaveBeenCalledTimes(2);
  now += 1;
  expect(await cache.read(input())).toMatchObject({
    cache: "miss",
    payload: payload(2),
  });
  expect(fetcher).toHaveBeenCalledTimes(3);
});

test("GraphQL errors are never cached as successful data", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ errors: [{ message: "Rate limited" }] }),
    )
    .mockResolvedValueOnce(success());
  const cache = new MorphoGraphqlCache(fetcher);
  await expect(cache.read(input())).rejects.toThrow(
    "Couldn’t load Blue markets",
  );
  expect((await cache.read(input())).payload).toEqual(payload());
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test.each(["90", "Thu, 01 Jan 1970 00:01:31 GMT"])(
  "429 cooldown honors Retry-After %s across all keys",
  async (retryAfter) => {
    let now = 1000;
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("rate limited", {
          status: 429,
          headers: { "retry-after": retryAfter },
        }),
      )
      .mockResolvedValueOnce(success());
    const cache = new MorphoGraphqlCache(fetcher, () => now);
    await expect(cache.read(input())).rejects.toMatchObject({
      status: 429,
      retryAfter: 90,
    });
    now += 89_999;
    await expect(cache.read(input(8453))).rejects.toMatchObject({
      status: 429,
      retryAfter: 1,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    now += 1;
    expect((await cache.read(input(8453))).cache).toBe("miss");
    expect(fetcher).toHaveBeenCalledTimes(2);
  },
);

test("a local rolling request budget prevents exceeding the upstream limit", async () => {
  let now = 1000;
  const fetcher = vi.fn(async () => success());
  const cache = new MorphoGraphqlCache(fetcher, () => now, 2);
  await cache.read(input());
  await cache.read(input(8453));
  await expect(cache.read(input(1, 500))).rejects.toMatchObject({
    status: 429,
    retryAfter: 60,
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
  // Cached responses remain usable after the upstream budget is exhausted.
  expect((await cache.read(input())).cache).toBe("hit");
  now += 60_000;
  expect((await cache.read(input(1, 500))).cache).toBe("miss");
});

test("only the supported read query and valid chain/page variables reach upstream", async () => {
  const fetcher = vi.fn(async () => success());
  const cache = new MorphoGraphqlCache(fetcher);
  for (const request of [
    null,
    {},
    { ...input(), query: "mutation { anything }" },
    input(10),
    input(1, -1),
    input(1, 0.5),
  ])
    await expect(cache.read(request)).rejects.toThrow(
      "supported Blue markets query",
    );
  expect(fetcher).not.toHaveBeenCalled();
});

test("the cache is bounded even if many different pages are requested", async () => {
  const fetcher = vi.fn(async () => success());
  const cache = new MorphoGraphqlCache(fetcher);
  for (let skip = 0; skip < 129; skip++) await cache.read(input(1, skip));
  await cache.read(input(1, 128));
  expect(fetcher).toHaveBeenCalledTimes(129);
  await cache.read(input());
  expect(fetcher).toHaveBeenCalledTimes(130);
});

test("the proxy route works without a selected deployment and returns cached GraphQL payloads", async () => {
  const fetcher = vi.fn(async () => success());
  const server = createBookServer(
    new Map(),
    undefined,
    new MorphoGraphqlCache(fetcher),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const bound = server.address();
    if (!bound || typeof bound === "string")
      throw new Error("Missing server port");
    const url = `http://127.0.0.1:${bound.port}/morpho/graphql`;
    const options = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input()),
    };
    const first = await fetch(url, options);
    expect(first.status).toBe(200);
    expect(first.headers.get("x-morpho-cache")).toBe("miss");
    expect(await first.json()).toEqual(payload());
    expect((await fetch(url, options)).headers.get("x-morpho-cache")).toBe(
      "hit",
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect((await fetch(url, { ...options, body: "{}" })).status).toBe(400);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
