// Read-only onchain. Pin a confirmed, direct Base creation to the local build.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import {
  createPublicClient,
  encodeDeployData,
  getAddress,
  getContractAddress,
  http,
  keccak256,
} from "viem";
import {
  fixedHex,
  networks,
  previewMarketTerms,
  productAbi,
  productConfig,
  readDeployment,
} from "../packages/sdk/src/index.ts";

const read = (path) => readFileSync(path, "utf8");
const chainsFile = "packages/sdk/chains.json";
const chains = JSON.parse(read(chainsFile));
const base = chains.find((chain) => chain.chainId === 8453);
const pin = networks.base;
const artifact = (name) =>
  JSON.parse(read(`contracts/out/TermProduct.sol/${name}.json`));
const product = artifact("TermProduct");
const resolver = artifact("MarketResolver");
const creation = encodeDeployData({
  abi: productAbi,
  bytecode: product.bytecode.object,
  args: [pin.core, pin.tenors, pin.blueFactory],
});

// The constructor patches the deployed addresses and EIP-712 domain into
// the runtime. Check every other byte and pin the actual unmasked hashes.
function checkCode(code, { deployedBytecode }, label) {
  assert(
    code && code.length === deployedBytecode.object.length,
    `${label} length mismatch`,
  );
  const mask = (hex) => {
    const bytes = Buffer.from(hex.slice(2), "hex");
    for (const { start, length } of Object.values(
      deployedBytecode.immutableReferences,
    ).flat())
      bytes.fill(0, start, start + length);
    return bytes;
  };
  assert(
    mask(code).equals(mask(deployedBytecode.object)),
    `${label} runtime mismatch`,
  );
  return keccak256(code);
}

export async function verifyCreation(client, hash) {
  assert.equal(await client.getChainId(), 8453);
  const [tx, receipt, head] = await Promise.all([
    client.getTransaction({ hash }),
    client.getTransactionReceipt({ hash }),
    client.getBlockNumber(),
  ]);
  assert.equal(receipt.status, "success");
  assert.equal(tx.to, null, "Expected direct contract creation");
  assert.equal(tx.value, 0n);
  assert.equal(
    keccak256(tx.input),
    keccak256(creation),
    "Creation bytecode or constructor mismatch",
  );
  assert.equal(tx.blockHash, receipt.blockHash);
  assert(head >= receipt.blockNumber + 2n, "Wait for three Base confirmations");
  const address = getAddress(receipt.contractAddress);
  assert.equal(
    address,
    getContractAddress({ from: tx.from, nonce: BigInt(tx.nonce) }),
  );
  const resolverAddress = getContractAddress({ from: address, nonce: 1n });
  const [code, resolverCode, target] = await Promise.all([
    client.getCode({ address }),
    client.getCode({ address: resolverAddress }),
    client.readContract({
      ...productConfig(address),
      functionName: "resolver",
    }),
  ]);
  assert.equal(target, resolverAddress);
  const runtimeHash = checkCode(code, product, "TermProduct");
  const resolverRuntimeHash = checkCode(
    resolverCode,
    resolver,
    "MarketResolver",
  );
  for (const tradingMarketId of base.blueMarketIds) {
    const deployment = await readDeployment(client, {
      network: "base",
      chainId: 8453,
      product: address,
      tradingMarketId,
    });
    assert.equal(deployment.supportsExactApr, true);
    assert.deepEqual(deployment.tenors, pin.tenors);
    const block = await client.getBlock();
    for (const tenor of pin.tenors) {
      const terms = await previewMarketTerms(
        client,
        address,
        tradingMarketId,
        tenor,
        block.timestamp,
        block.number,
      );
      assert(
        terms.tickSpacing > 0 &&
          terms.continuousFee === 0 &&
          terms.settlementFee === 0n,
        "APR unavailable for configured market",
      );
      assert.equal(terms.maturity, block.timestamp + BigInt(tenor));
    }
  }
  return {
    address,
    fromBlock: Number(receipt.blockNumber),
    runtimeHash,
    transaction: hash,
    resolver: resolverAddress,
    resolverRuntimeHash,
  };
}

function activate(next) {
  const old = base.product;
  if (old.address === next.address) return;
  const updates = new Map();
  for (const file of [
    "config.yaml",
    "config.base.cloud.yaml",
    "config.base.yaml",
    "config.multichain.yaml",
  ]) {
    const path = `apps/indexer/${file}`;
    const source = read(path);
    assert(
      source.includes(old.address) && source.includes(String(old.fromBlock)),
      `Unexpected Base indexer pin in ${file}`,
    );
    updates.set(
      path,
      source
        .replace(old.address, next.address)
        .replace(String(old.fromBlock), String(next.fromBlock)),
    );
  }
  for (const path of [
    "README.md",
    "docs/base-poc.md",
    "apps/indexer/README.md",
  ]) {
    updates.set(
      path,
      read(path)
        .replaceAll(old.address, next.address)
        .replaceAll(String(old.fromBlock), String(next.fromBlock))
        .replaceAll(old.transaction, next.transaction),
    );
  }
  base.product = next;
  updates.set(chainsFile, `${JSON.stringify(chains, null, 2)}\n`);
  for (const [path, text] of updates) writeFileSync(path, text);
}

if (import.meta.main) {
  const hash = fixedHex(process.argv[2], 32);
  const results = await Promise.all(
    ["https://mainnet.base.org", "https://base-rpc.publicnode.com"].map((url) =>
      verifyCreation(createPublicClient({ transport: http(url) }), hash),
    ),
  );
  assert.deepEqual(results[0], results[1], "Base RPCs disagree");
  console.log("Verified Base deployment", results[0]);
  if (process.argv[3] === "--apply") activate(results[0]);
}
