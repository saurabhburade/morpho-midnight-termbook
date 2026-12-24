import { readFileSync } from "node:fs";

const readConfig = (file) => readFileSync(new URL(file, import.meta.url));

if (
  !readConfig("../config.yaml").equals(readConfig("../config.base.cloud.yaml"))
) {
  throw new Error("config.yaml and config.base.cloud.yaml must match");
}
