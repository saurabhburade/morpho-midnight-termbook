import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    env: { ENVIO_CONFIG: "config.test.yaml" },
    testTimeout: 20_000,
  },
});
