export function bookUrl(
  path: string,
  origin = (import.meta as ImportMeta & { env?: { VITE_BOOK_URL?: string } })
    .env?.VITE_BOOK_URL,
) {
  if (!origin) return `/api${path}`;
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.origin !== origin.replace(/\/$/, ""))
    throw new Error("VITE_BOOK_URL must be a public HTTPS origin");
  return url.origin + path;
}
