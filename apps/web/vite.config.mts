import { fileURLToPath } from "node:url";
import tailwind from "@tailwindcss/vite";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(
    mode,
    fileURLToPath(new URL("../..", import.meta.url)),
    "",
  );
  const proxy = {
    "/api": {
      target: env.BOOK_URL || "http://127.0.0.1:8080",
      rewrite: (path: string) => path.replace(/^\/api/, ""),
    },
  };
  return {
    plugins: [tailwind()],
    resolve: {
      alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
    },
    server: {
      host: "127.0.0.1",
      proxy,
      watch: { usePolling: true, interval: 300 },
    },
    preview: { host: "127.0.0.1", proxy },
    build: {
      rolldownOptions: {
        onLog(level, log, handler) {
          if (log.code !== "MODULE_LEVEL_DIRECTIVE") handler(level, log);
        },
      },
    },
  };
});
