import { createDevRpcProxy } from "../../../../dev-rpc";
import { forkBookPricing } from "../../../fork-book-pricing";
import { forkPositionMetadata } from "../../../fork-position-metadata";
import type { Deployment, HostedChain } from "../../../market";

const loopback = "http://127.0.0.1:8080";
const forkChainId = 31337;
const forkChain = { chainId: forkChainId, network: "ethereum" };
let devRpc:
  | { target: string; handle: ReturnType<typeof createDevRpcProxy> }
  | undefined;

function isLoopback(url: URL) {
  return ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
}

function apiOrigin(value: string, loopbackOnly = false) {
  if (!value) return;
  const url = URL.parse(value);
  if (
    !url ||
    url.origin !== value.replace(/\/$/, "") ||
    (loopbackOnly && !isLoopback(url)) ||
    (url.protocol !== "https:" &&
      !(isLoopback(url) && url.protocol === "http:"))
  )
    return;
  return url;
}

async function combinedRegistry(request: Request, base: URL, fork: URL) {
  const { pathname, searchParams } = new URL(request.url);
  const chain = searchParams.get("chainId");
  const options = {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(5_000)]),
  } as const;
  const read = async <T>(origin: URL, path: string): Promise<T> => {
    const response = await fetch(new URL(path, origin), options);
    if (!response.ok) throw new Error("Deployment registry unavailable");
    return response.json();
  };
  const [baseResult, forkResult] = await Promise.allSettled([
    chain === null || chain === "8453"
      ? read<{ chains: HostedChain[]; deployments: Deployment[] }>(
          base,
          "/deployments?chainId=8453&includeChains=1",
        )
      : undefined,
    chain === null || chain === String(forkChainId)
      ? read<Deployment[]>(fork, `/deployments?chainId=${forkChainId}`)
      : undefined,
  ]);
  const baseRegistry =
    baseResult.status === "fulfilled" ? baseResult.value : undefined;
  const forkDeployments =
    forkResult.status === "fulfilled" && Array.isArray(forkResult.value)
      ? forkResult.value.filter(
          (deployment) => deployment?.chainId === forkChainId,
        )
      : [];
  const chains = [
    ...(baseRegistry?.chains ?? []),
    ...(forkDeployments.length ? [forkChain] : []),
  ];
  if (
    !chains.length &&
    [baseResult, forkResult].some(({ status }) => status === "rejected")
  )
    return Response.json({ error: "Quote book unavailable" }, { status: 502 });
  const deployments = [
    ...(baseRegistry?.deployments ?? []),
    ...forkDeployments,
  ];
  const body =
    pathname === "/api/chains"
      ? chains
      : searchParams.get("includeChains") === "1"
        ? { chains, deployments }
        : deployments;
  return Response.json(body, { headers: { "cache-control": "no-store" } });
}

async function forward(request: Request) {
  const development = process.env.NODE_ENV === "development";
  const anvilEnabled =
    development && process.env.NEXT_PUBLIC_ANVIL_WALLET === "1";
  const url = new URL(request.url);
  const { pathname, search, searchParams } = url;
  const path = pathname.slice("/api".length);
  const dev = path === "/dev" || path.startsWith("/dev/");
  const fork =
    (development || process.env.NEXT_PUBLIC_ETHEREUM_FORK === "1") &&
    apiOrigin(process.env.ETHEREUM_FORK_API_URL ?? "", true);
  if (dev && !anvilEnabled && !fork)
    return Response.json({ error: "Endpoint not found" }, { status: 404 });

  const base = apiOrigin(
    process.env.BOOK_URL ||
      process.env.VITE_BOOK_URL ||
      (development ? loopback : ""),
  );
  const deployment = searchParams.get("deployment");
  const chain = searchParams.get("chainId");
  const useCombinedRegistry =
    base &&
    fork &&
    request.method === "GET" &&
    (path === "/deployments" || path === "/chains") &&
    (chain === null || chain === "8453" || chain === String(forkChainId));
  const forkDeployment =
    deployment === "anvil-ethereum" ||
    deployment?.startsWith("anvil-ethereum-");
  const useFork =
    !!fork && (dev || forkDeployment || chain === String(forkChainId));
  if (
    fork &&
    chain !== null &&
    (deployment !== null || dev) &&
    (chain === String(forkChainId)) !== Boolean(forkDeployment || dev)
  )
    return Response.json(
      { error: "Deployment and chain ID do not match" },
      { status: 400 },
    );
  const destination = useFork ? fork : base;
  if (!destination)
    return Response.json(
      { error: "Quote book origin is not configured" },
      { status: 503 },
    );

  const headers = new Headers();
  for (const name of ["content-type", "origin"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (useFork || useCombinedRegistry) {
    const frontend = URL.parse(
      `${url.protocol}//${request.headers.get("host") ?? url.host}`,
    );
    const origin = headers.get("origin");
    if (
      !frontend ||
      !isLoopback(frontend) ||
      (origin && origin !== frontend.origin)
    )
      return Response.json(
        { error: "Local development endpoint" },
        { status: 403 },
      );
    // The standalone gateway accepts browser requests from its own port.
    // The combined frontend has already checked its browser origin here.
    headers.delete("origin");
  }
  if (useCombinedRegistry) return combinedRegistry(request, base, fork);

  if (path === "/dev/rpc" && request.method === "POST") {
    if (devRpc?.target !== destination.origin)
      devRpc = {
        target: destination.origin,
        handle: createDevRpcProxy(destination.origin),
      };
    return devRpc.handle(request, { forwardOrigin: !useFork });
  }

  destination.pathname = path;
  destination.search = search;
  const options = {
    method: request.method,
    headers,
    body: request.body,
    duplex: "half",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(30_000)]),
  } as const;
  try {
    const result = await fetch(destination, options);
    const readForkMetadata =
      path === "/positions"
        ? forkPositionMetadata
        : path === "/book"
          ? forkBookPricing
          : undefined;
    if (useFork && request.method === "GET" && result.ok && readForkMetadata) {
      const enriched = await readForkMetadata(
        result,
        destination,
        options.signal,
      ).catch(() => undefined);
      if (enriched)
        return Response.json(enriched, {
          headers: { "cache-control": "no-store" },
        });
    }
    return new Response(result.body, {
      status: result.status,
      headers: {
        "content-type":
          result.headers.get("content-type") ?? "application/json",
        "cache-control": "no-store",
      },
    });
  } catch {
    return Response.json({ error: "Quote book unavailable" }, { status: 502 });
  }
}

export const GET = forward;
export const POST = forward;
