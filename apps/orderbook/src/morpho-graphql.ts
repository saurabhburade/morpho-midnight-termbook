import {
  BLUE_MARKETS_QUERY,
  MORPHO_GRAPHQL_CACHE_MS,
} from "../../../packages/sdk/src/morpho-graphql.ts";

const endpoint = "https://api.morpho.org/graphql";
type Request = { query: string; variables: { chain: number; skip: number } };
type Entry = { payload: unknown; updatedAt: number; retryAt: number };

export class MorphoGraphqlError extends Error {
  readonly status: number;
  readonly retryAfter: number;
  constructor(message: string, status: number, retryAfter = 0) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

function parseRequest(value: unknown): Request {
  const input = value as Partial<Request> | null;
  const variables = input?.variables;
  if (
    !variables ||
    input?.query !== BLUE_MARKETS_QUERY ||
    ![1, 8453].includes(variables.chain ?? 0) ||
    !Number.isSafeInteger(variables.skip) ||
    (variables.skip ?? -1) < 0 ||
    (variables.skip ?? 0) > 1_000_000
  )
    throw new RangeError("Expected a supported Blue markets query");
  return {
    query: BLUE_MARKETS_QUERY,
    variables: { chain: variables.chain, skip: variables.skip },
  };
}

// One cache and upstream request budget serve every deployment and browser in
// this process. Never attach a browser's abort signal to a shared upstream call.
export class MorphoGraphqlCache {
  private readonly entries = new Map<string, Entry>();
  private readonly inFlight = new Map<string, Promise<Entry>>();
  private attempts: number[] = [];
  private retryAt = 0;

  private readonly fetcher: typeof fetch;
  private readonly now: () => number;
  private readonly budget: number;

  constructor(
    fetcher: typeof fetch = (...args) => fetch(...args),
    now: () => number = Date.now,
    budget = 900,
  ) {
    this.fetcher = fetcher;
    this.now = now;
    this.budget = budget;
  }

  async read(value: unknown) {
    const input = parseRequest(value);
    const key = `${input.variables.chain}/${input.variables.skip}`;
    const cached = this.entries.get(key);
    if (cached) {
      this.entries.delete(key);
      this.entries.set(key, cached);
      if (this.now() < cached.updatedAt + MORPHO_GRAPHQL_CACHE_MS)
        return { ...cached, cache: "hit" as const };
      if (this.now() < Math.max(cached.retryAt, this.retryAt))
        return { ...cached, cache: "stale" as const };
    }
    try {
      const fresh = await this.refresh(key, input);
      return { ...fresh, cache: "miss" as const };
    } catch (error) {
      if (!cached) throw error;
      // Keep the successful response, and back off after a failed revalidation.
      cached.retryAt = Math.max(this.now() + 30_000, this.retryAt);
      return { ...cached, cache: "stale" as const };
    }
  }

  private refresh(key: string, input: Request): Promise<Entry> {
    const existing = this.inFlight.get(key);
    if (existing) return existing;
    const job = this.load(input)
      .then((payload) => {
        const entry = { payload, updatedAt: this.now(), retryAt: 0 };
        this.entries.delete(key);
        this.entries.set(key, entry);
        while (this.entries.size > 128) {
          const oldest = this.entries.keys().next().value;
          if (oldest !== undefined) this.entries.delete(oldest);
        }
        return entry;
      })
      .finally(() => {
        this.inFlight.delete(key);
      });
    this.inFlight.set(key, job);
    return job;
  }

  private async load(input: Request) {
    const now = this.now();
    this.attempts = this.attempts.filter((time) => time > now - 60_000);
    const retryAt = Math.max(
      this.retryAt,
      this.attempts.length >= this.budget ? this.attempts[0] + 60_000 : 0,
    );
    if (now < retryAt)
      throw new MorphoGraphqlError(
        "Morpho API refresh is temporarily rate limited",
        429,
        Math.ceil((retryAt - now) / 1000),
      );
    this.attempts.push(now);
    const response = await this.fetcher(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 429) {
      const header = response.headers.get("retry-after");
      const seconds = header === null ? NaN : Number(header);
      const deadline = Number.isFinite(seconds)
        ? now + Math.max(1, seconds) * 1000
        : Date.parse(header ?? "");
      this.retryAt = Math.max(
        this.retryAt,
        Number.isFinite(deadline) ? deadline : now + 60_000,
      );
      throw new MorphoGraphqlError(
        "Morpho API refresh is temporarily rate limited",
        429,
        Math.ceil((this.retryAt - now) / 1000),
      );
    }
    if (!response.ok)
      throw new MorphoGraphqlError(
        `Morpho API returned ${response.status}`,
        502,
      );
    const payload = (await response.json()) as {
      data?: {
        markets?: { items?: unknown; pageInfo?: { countTotal?: number } };
      };
      errors?: unknown[];
    };
    if (
      payload.errors?.length ||
      !Array.isArray(payload.data?.markets?.items) ||
      !Number.isSafeInteger(payload.data?.markets?.pageInfo?.countTotal)
    )
      throw new MorphoGraphqlError("Couldn’t load Blue markets.", 502);
    return payload;
  }
}

export const morphoGraphqlCache = new MorphoGraphqlCache();
