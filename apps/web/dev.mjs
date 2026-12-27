import { fileURLToPath } from "node:url";

// Next also uses Watchpack to discover routes. Poll alongside Turbopack on
// filesystems that do not deliver native watch events.
process.env.WATCHPACK_POLLING ??= "300";
process.argv.splice(
  2,
  0,
  "dev",
  fileURLToPath(new URL(".", import.meta.url)),
  "--hostname",
  "127.0.0.1",
);
await import("next/dist/bin/next");
