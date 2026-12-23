import { fileURLToPath } from "node:url";
import tailwind from "@tailwindcss/vite";
import { defineConfig, loadEnv } from "vite";
import { createDevRpcProxy } from "./dev-rpc";
import { serveMorphoGraphql } from "../orderbook/src/morpho-graphql-http.ts";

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
    plugins: [
      tailwind(),
      {
        name: "morpho-graphql-cache",
        configureServer(server) {
          const rpc = createDevRpcProxy(
            env.BOOK_URL || "http://127.0.0.1:8080",
          );
          server.middlewares.use("/api/dev/rpc", (request, response, next) => {
            if (request.method !== "POST") return next();
            void rpc(request, response);
          });
          // The long-lived fork gateway can predate this route. Serve the same
          // cache handler before proxying, so Vite reloads do not reset the fork.
          server.middlewares.use(
            "/api/morpho/graphql",
            (request, response, next) => {
              if (request.method !== "POST") return next();
              void serveMorphoGraphql(request, response);
            },
          );
        },
      },
    ],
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
