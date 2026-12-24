import { createClient } from "@libsql/client";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { zeroAddress, zeroHash } from "viem";
import { LibsqlStore } from "../apps/orderbook/src/libsql-store.ts";

async function smoke() {
  const url = process.env.TURSO_DATABASE_URL;
  const authToken = process.env.TURSO_AUTH_TOKEN;
  if (!url?.startsWith("libsql://") || !authToken)
    throw new Error("Missing Turso settings");
  const db = createClient({ url, authToken });
  try {
    assert.equal((await db.execute("SELECT 1")).rows[0][0], 1);
    console.log("Turso SELECT 1 passed");
    const tx = await db.transaction("write");
    try {
      const scope = "smoke/" + randomUUID();
      const store = await LibsqlStore.open(tx, scope);
      const signed = {
        signature: "0x" + "00".repeat(65),
        quote: {
          maker: zeroAddress,
          buy: true,
          tenor: 2592000,
          start: 1n,
          expiry: 200n,
          tick: 4300,
          maxAssets: 2n ** 100n,
          continuousFeeCap: 0,
          allowedTaker: zeroAddress,
          tradingMarketId: zeroHash,
          policyHash: zeroHash,
          salt: zeroHash,
          collateralPerUnitWad: 0n,
          maxCollateral: 0n,
          blueMarketId: zeroHash,
          revolving: false,
          lockCollateral: false,
        },
      };
      assert(
        await store.put(zeroHash, signed, {
          receivedAt: 1n,
          timestamp: 2n,
          blockNumber: 3n,
        }),
      );
      assert.equal(await store.put(zeroHash, signed), false);
      const reopened = await LibsqlStore.open(tx, scope);
      assert.deepEqual(await reopened.get(zeroHash), signed);
      assert.equal(await store.archiveExpired(201n), 1);
      await store.restoreUnexpired(200n);
      assert.equal((await store.active(200n)).length, 1);
    } finally {
      await tx.rollback();
    }
    console.log("Quote roundtrip passed and transaction rolled back");
  } finally {
    db.close();
  }
}
smoke().catch((error) => {
  console.error(
    error.cause?.status === 401
      ? "Turso rejected authentication (HTTP 401)"
      : "Turso smoke failed. Check server settings and database permissions.",
  );
  process.exitCode = 1;
});
