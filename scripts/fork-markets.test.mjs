import assert from "node:assert/strict";
import test from "node:test";
import { getAddress, zeroAddress } from "viem";
import { networks, parseMarket } from "../packages/sdk/src/index.ts";
import { findTemplate, forkResolver } from "./fork-markets.mjs";

for (const network of ["ethereum", "base"]) {
  const pin = networks[network];
  const market = parseMarket(pin.market);
  const loan = market.loanToken;
  const collateral = getAddress(pin.wrappedCollateral);

  test(`${network} skips a missing template and validates the next catalog page`, async (t) => {
    const missing = `0x${"0".repeat(64)}`;
    const row = {
      chain_id: pin.chainId,
      listed: true,
      loan_token: loan,
      collaterals: [{ token: collateral }],
    };
    t.mock.method(globalThis, "fetch", async (url) => {
      assert.equal(url.searchParams.get("chain_ids"), String(pin.chainId));
      assert.equal(url.searchParams.get("loan_assets"), loan);
      assert.ok(
        [zeroAddress, collateral].includes(
          url.searchParams.get("collateral_assets"),
        ),
      );
      const next = url.searchParams.has("cursor");
      return Response.json({
        cursor: next ? null : "next",
        data: [{ ...row, market_id: next ? pin.templateId : missing }],
      });
    });
    const client = {
      readContract: async ({ args }) => {
        if (args[0] === missing) throw new Error("absent from fork");
        return market;
      },
    };
    assert.equal(
      await findTemplate(client, pin, loan, collateral),
      pin.templateId,
    );
    await assert.rejects(
      findTemplate(client, pin, loan, zeroAddress),
      /No compatible/,
    );
    await assert.rejects(
      findTemplate(
        { readContract: async () => ({ ...market, maturity: 1n }) },
        pin,
        loan,
        collateral,
      ),
      /No compatible/,
    );
  });

  test(`${network} reuses the same book and rejects other chains`, async () => {
    const books = new Map([
      ["existing", { deployment: { market, wrapped: collateral } }],
    ]);
    const resolve = forkResolver({ books, pin });
    const pair = {
      chainId: pin.chainId,
      loanToken: loan,
      collateralToken: collateral,
    };
    await assert.rejects(resolve({ ...pair, chainId: 0 }), /different fork/);
    assert.deepEqual(await Promise.all([resolve(pair), resolve(pair)]), [
      { id: "existing" },
      { id: "existing" },
    ]);
    assert.equal(books.size, 1);
  });
}
