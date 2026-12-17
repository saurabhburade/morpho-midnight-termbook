import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { parseEventLogs } from "viem";
import { json, loopbackUrl, productAbi } from "../packages/sdk/src/index.ts";

const origin = loopbackUrl(process.env.FORK_WEB_URL ?? "http://127.0.0.1:5173");
const seeded = JSON.parse(
  await readFile("artifacts/fork-history.json", "utf8"),
);
async function get(path) {
  const response = await fetch(new URL(`/api${path}`, origin));
  assert.ok(response.ok, `History request failed: ${response.status}`);
  return response.json();
}
async function rpc(method, params) {
  const response = await fetch(new URL("/api/dev/rpc", origin), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: json({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const payload = await response.json();
  assert.ok(response.ok && !payload.error, json(payload.error));
  return payload.result;
}
assert.equal(BigInt(await rpc("eth_chainId", [])), 31337n);
assert.match(await rpc("web3_clientVersion", []), /anvil/i);
const deployment = (await get("/deployments")).find(
  (row) => row.product.toLowerCase() === seeded.product.toLowerCase(),
);
assert.ok(deployment, "Seeded deployment is not served by this app");
const totals = [];
for (const tenor of deployment.tenors) {
  const params = new URLSearchParams({
    deployment: deployment.id,
    tenor: String(tenor),
    window: String(180 * 86400),
  });
  const history = await get(`/history?${params}`);
  assert.equal(history.snapshot.stale, false);
  const expected = seeded.executions.filter((row) => row.tenor === tenor);
  const hashes = new Set(expected.map((row) => row.transactionHash));
  const fills = history.fills.filter((row) => hashes.has(row.transactionHash));
  assert.equal(fills.length, expected.length);
  assert.equal(
    new Set(fills.map((row) => `${row.transactionHash}:${row.logIndex}`)).size,
    fills.length,
  );
  const publications = history.publications.filter((row) =>
    seeded.publications.some((item) => item.id === row.id),
  );
  assert.equal(
    publications.length,
    seeded.publications.filter((row) => row.tenor === tenor).length,
  );
  for (let offset = 0; offset < fills.length; offset += 8) {
    await Promise.all(
      fills.slice(offset, offset + 8).map(async (fill) => {
        const receipt = await rpc("eth_getTransactionReceipt", [
          fill.transactionHash,
        ]);
        assert.equal(receipt.status, "0x1");
        assert.equal(BigInt(receipt.blockNumber), BigInt(fill.blockNumber));
        const block = await rpc("eth_getBlockByNumber", [
          receipt.blockNumber,
          false,
        ]);
        assert.equal(BigInt(block.timestamp), BigInt(fill.executionTimestamp));
        const event = parseEventLogs({
          abi: productAbi,
          eventName: "Filled",
          logs: receipt.logs.filter(
            (log) => log.address.toLowerCase() === seeded.product.toLowerCase(),
          ),
        })[0];
        assert.ok(event);
        assert.equal(event.args.units, BigInt(fill.units));
        assert.equal(event.args.buyerAssets, BigInt(fill.buyerAssets));
        assert.equal(event.args.sellerAssets, BigInt(fill.sellerAssets));
        const lend =
          ((Number(fill.units) / Number(fill.buyerAssets)) **
            ((365 * 86400) / tenor) -
            1) *
          100;
        const borrow =
          ((Number(fill.units) / Number(fill.sellerAssets)) **
            ((365 * 86400) / tenor) -
            1) *
          100;
        assert.ok(Math.abs(fill.lendApy - lend) < 1e-8);
        assert.ok(Math.abs(fill.borrowApy - borrow) < 1e-8);
      }),
    );
  }
  for (const publication of publications) {
    const executions = fills.filter((fill) => fill.digest === publication.id);
    assert.equal(executions.length, 2);
    assert.ok(
      executions.every(
        (fill) =>
          BigInt(fill.executionTimestamp) > BigInt(publication.timestamp),
      ),
    );
    assert.ok(BigInt(publication.receivedAt) >= BigInt(publication.timestamp));
    const consumed = executions.reduce(
      (sum, fill) =>
        sum + BigInt(publication.buy ? fill.buyerAssets : fill.sellerAssets),
      0n,
    );
    assert.ok(consumed > 0n && consumed < BigInt(publication.maxAssets));
  }
  for (const buy of [true, false]) {
    const publication = publications.find((row) => row.buy === buy);
    const quote = await get(
      `/quotes/${publication.id}?deployment=${deployment.id}`,
    );
    assert.equal(quote.state.status, "partially filled");
    const consumed = fills
      .filter((fill) => fill.digest === publication.id)
      .reduce(
        (sum, fill) => sum + BigInt(buy ? fill.buyerAssets : fill.sellerAssets),
        0n,
      );
    assert.equal(BigInt(quote.state.consumed), consumed);
    assert.equal(
      BigInt(quote.state.remaining),
      BigInt(publication.maxAssets) - consumed,
    );
  }
  totals.push({
    tenor,
    publications: publications.length,
    fills: fills.length,
    firstTimestamp: fills[0].executionTimestamp,
    lastTimestamp: fills.at(-1).executionTimestamp,
  });
}
const result = {
  verified: true,
  chainId: 31337,
  product: seeded.product,
  quoteCount: seeded.quoteCount,
  fillCount: seeded.fillCount,
  tenors: totals,
};
await writeFile("artifacts/fork-history-check.json", `${json(result, 2)}\n`);
console.log(json(result, 2));
