import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout } from "node:timers/promises";
import {
  clientFor,
  fixture,
  json,
  loopbackUrl,
  networks,
  verifyUpstream,
} from "../packages/sdk/src/index.ts";

const [mode, network = "ethereum"] = process.argv.slice(2);
if (
  !Object.hasOwn(networks, network) ||
  (network !== "ethereum" && mode !== "test")
) {
  console.error(
    "Choose Ethereum for demo and gas commands or Ethereum or Base for fork tests.",
  );
  process.exit(1);
}
const rpcVar = `${network.toUpperCase()}_ARCHIVE_RPC_URL`;
const upstream = process.env[rpcVar];
if (!upstream) {
  console.error(
    `${rpcVar} is required. Provide an archive RPC serving pinned block ${networks[network].blockNumber}.`,
  );
  process.exit(1);
}

function redact(value) {
  return String(value).replaceAll(upstream, "[archive RPC]");
}

async function run(program, args, env) {
  const child = spawn(program, args, {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const [input, output] of [
    [child.stdout, process.stdout],
    [child.stderr, process.stderr],
  ]) {
    input.setEncoding("utf8");
    let remaining = "";
    input.on("data", (chunk) => {
      remaining += chunk;
      const end = remaining.lastIndexOf("\n");
      if (end !== -1) {
        output.write(redact(remaining.slice(0, end + 1)));
        remaining = remaining.slice(end + 1);
      }
    });
    input.on("end", () => output.write(redact(remaining)));
  }
  const [code] = await once(child, "close");
  if (code !== 0) throw new Error(`${program} exited with status ${code}`);
}

async function freePort() {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  await new Promise((resolve, reject) =>
    socket.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

let anvil;
try {
  console.log(
    "Upstream preflight",
    json(await verifyUpstream(upstream, network)),
  );
  if (["test", "gas", "gas-check"].includes(mode)) {
    const env = {
      FORK_RPC_URL: upstream,
      FOUNDRY_GAS_SNAPSHOT_EMIT: String(mode === "gas"),
    };
    const base = ["--root", "contracts", "--threads", "2"];
    const gasSuite = ["--match-contract", "ForkGasTest"];
    if (mode === "test") {
      await run(
        "forge",
        [
          "test",
          ...base,
          "--match-contract",
          network === "base"
            ? "^BaseForkTest$"
            : "^(CollateralLockForkTest|ForkGasTest|MatchingForkTest|LifecycleForkInvariantTest|MaturityForkTest|SequenceForkInvariantTest|SettlementForkTest|RevolvingForkTest)$",
        ],
        env,
      );
    } else if (mode === "gas-check") {
      await run(
        "forge",
        [
          "snapshot",
          ...base,
          ...gasSuite,
          "--check",
          "contracts/.gas-snapshot-fork",
          "--tolerance",
          "3",
        ],
        env,
      );
    } else {
      await run(
        "forge",
        [
          "snapshot",
          ...base,
          ...gasSuite,
          "--snap",
          "contracts/.gas-snapshot-fork",
        ],
        env,
      );
      await run("forge", ["test", ...base, ...gasSuite, "--gas-report"], {
        ...env,
        FOUNDRY_GAS_SNAPSHOT_EMIT: "false",
      });
    }
  } else if (mode === "demo") {
    const buildEnv = {
      FOUNDRY_CACHE_PATH: "../.data/demo-cache",
      FOUNDRY_OUT: "../.data/demo-out",
    };
    await run(
      "forge",
      ["build", "--root", "contracts", "--skip", "test"],
      buildEnv,
    );
    let rpc = process.env.FORK_LOCAL_RPC_URL;
    if (!rpc) {
      const port = await freePort();
      rpc = `http://127.0.0.1:${port}`;
      anvil = spawn(
        "anvil",
        [
          "--fork-url",
          upstream,
          "--fork-block-number",
          String(fixture.blockNumber),
          "--chain-id",
          "31337",
          "--host",
          "127.0.0.1",
          "--port",
          String(port),
          "--silent",
          "--hardfork",
          "osaka",
        ],
        { stdio: "ignore" },
      );
    }
    rpc = loopbackUrl(rpc);
    const client = clientFor(rpc);
    let head;
    for (let retry = 0; retry < 40; ++retry) {
      try {
        head = await client.getBlock();
        break;
      } catch {
        if (anvil?.exitCode != null) break;
        await setTimeout(250);
      }
    }
    if (
      !head ||
      head.hash !== fixture.blockHash ||
      head.number !== BigInt(fixture.blockNumber) ||
      (await client.getChainId()) !== 31337
    ) {
      throw new Error(
        "Demo requires an isolated, pristine Anvil fork at block 26598293 with signing chain ID 31337",
      );
    }
    await run(process.execPath, ["apps/cli/src/demo.ts"], {
      WRITE_RPC_URL: rpc,
      READ_RPC_URL: rpc,
      TERM_PRODUCT_ARTIFACT: ".data/demo-out/TermProduct.sol/TermProduct.json",
    });
  } else {
    throw new Error("Unknown fork action");
  }
} catch (error) {
  const message =
    error && "shortMessage" in error
      ? error.shortMessage
      : error instanceof Error
        ? error.message
        : String(error);
  console.error(redact(message));
  process.exitCode = 1;
} finally {
  anvil?.kill();
}
