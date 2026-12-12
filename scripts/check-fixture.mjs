import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { marketId, networks, parseMarket } from "../packages/sdk/src/index.ts";
import manifest from "../fixtures/provenance.json" with { type: "json" };

for (const pin of Object.values(networks)) {
  const canonical = parseMarket(pin.market);
  assert.equal(marketId(canonical), pin.templateId);
  assert.equal(canonical.chainId, BigInt(pin.chainId));
  assert.equal(canonical.midnight, pin.core);
  assert(
    canonical.collateralParams.some(
      ({ token }) => token === pin.wrappedCollateral,
    ),
  );
}
for (const [path, checksum] of Object.entries(manifest.sha256)) {
  const bytes = readFileSync(new URL(`../${path}`, import.meta.url));
  assert.equal(
    createHash("sha256").update(bytes).digest("hex"),
    checksum,
    path,
  );
}
console.log(
  `Verified ${Object.keys(networks).length} network fixtures and ${Object.keys(manifest.sha256).length} source/ABI hashes`,
);
