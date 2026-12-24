import assert from "node:assert/strict";
import test from "node:test";
import { networks } from "../packages/sdk/src/index.ts";
import { forkResolver } from "./fork-markets.mjs";
import {
  parseBlueMarketIds,
  readChainFile,
} from "../packages/sdk/src/chain-config.ts";
for (const { network, blueMarketIds } of await readChainFile()) {
  const pin = networks[network];
  test(network + " resolves verified IDs only on their fork", async () => {
    const books = new Map(
      parseBlueMarketIds(blueMarketIds).map((tradingMarketId, index) => [
        index,
        { deployment: { tradingMarketId } },
      ]),
    );
    const resolve = forkResolver({ books, pin });
    for (const [id, { deployment }] of books) {
      const payload = {
        chainId: pin.chainId,
        tradingMarketId: deployment.tradingMarketId,
      };
      assert.deepEqual(await resolve(payload), { id });
      await assert.rejects(
        resolve({ ...payload, chainId: 0 }),
        /different fork/,
      );
      await assert.rejects(
        resolve({ ...payload, tradingMarketId: pin.templateId }),
        /No verified/,
      );
      await assert.rejects(
        resolve({ ...payload, tradingMarketId: "invalid" }),
        /hexadecimal/,
      );
    }
  });
}
