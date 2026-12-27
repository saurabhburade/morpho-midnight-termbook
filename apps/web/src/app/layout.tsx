import type { Metadata, Viewport } from "next";
import Script from "next/script";
import type { ReactNode } from "react";
import "../style.css";
import "../terminal.css";

export const metadata: Metadata = {
  title: "Midnight — Fixed-rate lending",
  icons: "/brand/morpho-symbol-light.svg",
};

export const viewport: Viewport = { themeColor: "#fafafa" };

const initializeTheme = `try {
  if (localStorage.getItem("midnight-theme") === "dark") {
    document.documentElement.dataset.theme = "dark";
  }
} catch {}`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script>{initializeTheme}</script>
        <link
          rel="preload"
          href="/fonts/InterVariable.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
      </head>
      <body>
        {children}
        <Script
          src="https://brand.morpho.org/snippet.v2.js"
          integrity="sha384-fMtN9A+xX0AyP3muvGxHVeM1bIrPT3vs8CAM4bzWCCEqvdtmICMsbTFamjvM01aw"
          crossOrigin="anonymous"
        />
      </body>
    </html>
  );
}
