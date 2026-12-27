"use client";

import dynamic from "next/dynamic";

// Wallet discovery and the saved theme depend on browser APIs at startup.
export const Terminal = dynamic(() => import("../main"), {
  ssr: false,
  loading: () => (
    <main className="workspace" aria-busy="true">
      <p className="sr-only" role="status">
        Loading Midnight
      </p>
    </main>
  ),
});
