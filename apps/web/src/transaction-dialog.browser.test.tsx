import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { base } from "viem/chains";
import { expect, it } from "vitest";
import { page } from "vitest/browser";
import {
  type CompletedTransactionStep,
  retainTransactionSteps,
  type TransactionState,
} from "./transaction";
import { TransactionStatus } from "./transaction-dialog";
import "./style.css";
import "./terminal.css";

const authorization = {
  label: "Midnight authorization",
  hash: `0x3e2f${"0".repeat(56)}a836`,
} as const;
const approval = {
  label: "USDC approval",
  hash: `0x817c${"0".repeat(56)}0e60`,
} as const;
const fillHash = `0xc9bb${"0".repeat(56)}db9c` as const;

function stepText(row: Element | undefined, selector: string) {
  const element = row?.querySelector(selector);
  return (
    element?.querySelector(".sr-only")?.textContent ?? element?.textContent
  );
}

async function expectFadeIn(element: Element) {
  const opacity = () => Number(getComputedStyle(element).opacity);
  expect(opacity()).toBeLessThan(0.5);
  await expect
    .poll(opacity, { interval: 16 })
    .toSatisfy((value) => value > 0.5 && value < 1);
  await expect.poll(opacity).toBe(1);
}

it("keeps completed steps in order while the fill status animates to Completed", async () => {
  const container = document.createElement("div");
  container.className = "review-status";
  container.style.width = "440px";
  document.body.append(container);
  const root = createRoot(container);
  let state: TransactionState = { phase: "review" };

  const rows = () => Array.from(container.querySelectorAll("li"));
  function show(next: TransactionState) {
    state = retainTransactionSteps(state, next);
    flushSync(() =>
      root.render(<TransactionStatus state={state} chainId={base.id} />),
    );
  }

  try {
    const completedSteps: CompletedTransactionStep[] = [];
    for (const step of [authorization, approval]) {
      show({
        phase: "approving",
        detail: "Approve in wallet",
        stepLabel: step.label,
      });
      expect(stepText(rows().at(-1), "strong")).toBe("Awaiting signature");
      show({
        phase: "confirming",
        detail: "Waiting for receipt",
        stepLabel: step.label,
        hash: step.hash,
      });
      expect(stepText(rows().at(-1), "strong")).toBe("Confirming");
      expect(rows().at(-1)?.querySelector("code")?.title).toBe(step.hash);

      completedSteps.push(step);
      show({
        phase: "preparing",
        detail: "Checking the next step",
        completedSteps: [...completedSteps],
      });
      const completedRows = rows().slice(0, -1);
      expect(
        completedRows.map((row) => row.querySelector("code")?.title),
      ).toEqual(completedSteps.map(({ hash }) => hash));
      const completedRow = completedRows.at(-1);
      if (!completedRow) throw new Error(`Missing completed ${step.label} row`);
      expect(stepText(completedRow, "strong")).toBe("Completed");
      await expectFadeIn(completedRow);
    }

    show({ phase: "signing", detail: "Confirm the fill in your wallet" });
    show({
      phase: "confirming",
      detail: "Waiting for receipt",
      hash: fillHash,
    });
    const [authorizationRow, approvalRow, fillRow] = rows();
    expect(rows()).toHaveLength(3);
    const fillLink = fillRow.querySelector("a");
    expect(fillLink?.getAttribute("href")).toBe(
      `${base.blockExplorers.default.url}/tx/${fillHash}`,
    );

    for (const [phase, label] of [
      ["syncing", "Confirmed"],
      ["success", "Completed"],
    ] as const) {
      show({ phase, detail: label, hash: fillHash });
      expect(rows()[0]).toBe(authorizationRow);
      expect(rows()[1]).toBe(approvalRow);
      expect(rows()[2]).toBe(fillRow);
      expect(fillRow.querySelector("a")).toBe(fillLink);
      expect(stepText(fillRow, "strong")).toBe(label);

      const incoming = Array.from(
        fillRow.querySelectorAll("strong .morphing-text-content"),
      ).find((element) => element.textContent === label);
      if (!incoming) throw new Error(`Missing ${label} status label`);
      await expectFadeIn(incoming);
      expect(
        fillRow.querySelectorAll("strong .morphing-text-content"),
      ).toHaveLength(1);
    }

    expect(
      rows().map((row) => [
        stepText(row, ".transaction-step-name"),
        row.querySelector("code")?.textContent,
        stepText(row, "strong"),
      ]),
    ).toEqual([
      ["Midnight authorization", "0x3e2f…a836", "Completed"],
      ["USDC approval", "0x817c…0e60", "Completed"],
      ["Transaction", "0xc9bb…db9c", "Completed"],
    ]);

    const hashLink = page.getByRole("link", { name: /0x817c…0e60/ });
    const link = hashLink.element();
    const hash = page.getByText("0x817c…0e60", { exact: true }).element();
    expect(getComputedStyle(hash).fontWeight).toBe("600");
    expect(getComputedStyle(link).textDecorationLine).toBe("none");
    await hashLink.hover();
    expect(getComputedStyle(link).textDecorationLine).toBe("underline");
  } finally {
    root.unmount();
    container.remove();
  }
});
