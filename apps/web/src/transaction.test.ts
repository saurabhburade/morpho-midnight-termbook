import { describe, expect, it } from "vitest";
import {
  ReceiptError,
  retainTransactionSteps,
  transactionError,
  type TransactionState,
} from "./transaction";

const hash = `0x${"a".repeat(64)}` as const;
const approved: TransactionState = {
  phase: "preparing",
  detail: "Next step",
  completedSteps: [{ label: "WETH approval", hash }],
};

describe("transaction progress", () => {
  it("keeps confirmed approvals when signing, syncing, or reporting an error", () => {
    for (const phase of ["signing", "syncing", "failed"] as const) {
      const next = retainTransactionSteps(approved, {
        phase,
        detail: "Progress",
      });
      expect(next).toMatchObject({
        phase,
        completedSteps: approved.completedSteps,
      });
    }
  });

  it("clears previous approvals when a new review starts", () => {
    expect(retainTransactionSteps(approved, { phase: "review" })).toEqual({
      phase: "review",
    });
    expect(
      retainTransactionSteps(
        { phase: "review" },
        { phase: "signing", detail: "Next action" },
      ),
    ).not.toHaveProperty("completedSteps");
  });

  it("shows an approval receipt failure against its approval step", () => {
    expect(
      transactionError(new ReceiptError(hash, false, "WETH approval")),
    ).toMatchObject({ phase: "unknown", hash, stepLabel: "WETH approval" });
    expect(
      transactionError(new ReceiptError(hash, true, "WETH approval")),
    ).toMatchObject({ phase: "failed", hash, stepLabel: "WETH approval" });
  });

  it("retains the approval label after wallet rejection", () => {
    expect(
      retainTransactionSteps(
        {
          phase: "approving",
          detail: "Approve spending",
          stepLabel: "WETH approval",
        },
        { phase: "rejected", detail: "Declined" },
      ),
    ).toMatchObject({ stepLabel: "WETH approval" });
  });
});
