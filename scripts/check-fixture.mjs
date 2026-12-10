import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { canonical, fixture, marketId } from "../packages/sdk/src/index.ts";
import manifest from "../fixtures/provenance.json" with { type: "json" };

assert.equal(marketId(canonical), fixture.templateId);
assert.equal(canonical.chainId, 1n);
assert.equal(canonical.midnight, fixture.core);
for (const [path, checksum] of Object.entries(manifest.sha256)) {
  const bytes = readFileSync(new URL(`../${path}`, import.meta.url));
  assert.equal(
    createHash("sha256").update(bytes).digest("hex"),
    checksum,
    path,
  );
}
console.log(
  `Verified fixture identity ${fixture.templateId} and ${Object.keys(manifest.sha256).length} source/ABI hashes`,
);
