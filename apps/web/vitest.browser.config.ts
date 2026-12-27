import { fileURLToPath } from "node:url";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  optimizeDeps: {
    include: [
      "@base-ui/react",
      "@base-ui/react/button",
      "@base-ui/react/checkbox",
      "@base-ui/react/dialog",
      "@base-ui/react/input",
      "@base-ui/react/popover",
      "@base-ui/react/select",
      "@base-ui/react/separator",
      "@tanstack/react-query",
      "class-variance-authority",
      "clsx",
      "lucide-react",
      "motion/react",
      "next/navigation",
      "react",
      "react-dom",
      "react-dom/client",
      "react/jsx-dev-runtime",
      "tailwind-merge",
      "viem",
      "viem/chains",
      "wagmi",
      "wagmi/actions",
      "wagmi/connectors",
    ],
  },
  test: {
    attachmentsDir: "artifacts/browser-tests",
    include: ["src/**/*.browser.test.tsx"],
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
    },
  },
});
