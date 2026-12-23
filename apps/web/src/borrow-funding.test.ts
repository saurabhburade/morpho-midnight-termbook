import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, test } from "vitest";
import { useBorrowFunding } from "./borrow-funding";
import type { Deployment } from "./market";

const deployment = { id: "one" } as Deployment;
function Preview({ observe }: { observe: (data: unknown) => void }) {
  observe(useBorrowFunding(deployment, "wallet", true).data);
  return null;
}
test("borrow funding keeps authoritative aggregate data available to validation without a summary component", () => {
  const client = new QueryClient();
  const authoritative = {
    reserved: "30000000",
    balanceReserved: "60000000",
    availableToQuote: "40000000",
  };
  client.setQueryData(
    ["borrow-wallet-funding", "one", "wallet"],
    authoritative,
  );
  let observed: unknown;
  renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(Preview, {
        observe: (data) => {
          observed = data;
        },
      }),
    ),
  );
  expect(observed).toEqual(authoritative);
  client.clear();
});
