import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import baseline from "../fixtures/receipt-gas.json" with { type: "json" };

const path =
  process.argv[2] ??
  `${process.env.DEMO_ARTIFACT_DIR ?? "artifacts/demo"}/replay.json`;
const replay = JSON.parse(readFileSync(path, "utf8"));
const actual = replay.gasUsed;
assert.deepEqual(
  Object.keys(actual).sort(),
  Object.keys(baseline.measurements).sort(),
  "Replay scenario set changed",
);
const toleranceBps = BigInt(baseline.toleranceBps);
for (const [name, expected] of Object.entries(baseline.measurements)) {
  const gas = BigInt(actual[name].gasUsed);
  const cap = (BigInt(expected.gasUsed) * (10_000n + toleranceBps)) / 10_000n;
  assert(gas <= cap, `${name} used ${gas} gas, above the ${cap} limit`);
}
console.log(
  `Checked ${Object.keys(actual).length} transaction gas measurements at +${baseline.toleranceBps} basis points`,
);
