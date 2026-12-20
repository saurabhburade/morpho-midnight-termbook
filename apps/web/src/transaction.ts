import {
  BaseError,
  ContractFunctionRevertedError,
  decodeErrorResult,
  InsufficientFundsError,
  UserRejectedRequestError,
  type Hex,
  parseAbi,
} from "viem";

export type CompletedTransactionStep = { label: string; hash: Hex };

export type TransactionState =
  | { phase: "review" }
  | {
      phase:
        | "preparing"
        | "approving"
        | "signing"
        | "confirming"
        | "syncing"
        | "success"
        | "failed"
        | "rejected"
        | "unknown";
      detail: string;
      hash?: Hex;
      stepLabel?: string;
      completedSteps?: CompletedTransactionStep[];
    };

export function retainTransactionSteps(
  previous: TransactionState,
  next: TransactionState,
): TransactionState {
  if (next.phase === "review" || previous.phase === "review") return next;
  return {
    ...next,
    completedSteps: next.completedSteps ?? previous.completedSteps,
    stepLabel:
      next.stepLabel ??
      (next.phase === "failed" || next.phase === "rejected"
        ? previous.stepLabel
        : undefined),
  };
}

export type TransactionProgress = (state: TransactionState) => void;

export class ReceiptError extends Error {
  readonly hash: Hex;
  readonly reverted: boolean;
  readonly stepLabel?: string;

  constructor(hash: Hex, reverted: boolean, stepLabel?: string) {
    super(
      reverted
        ? "The transaction reverted onchain."
        : "Waiting for a receipt timed out or failed. Check the transaction before retrying.",
    );
    this.hash = hash;
    this.stepLabel = stepLabel;
    this.reverted = reverted;
  }
}

const settlementErrors = parseAbi([
  "error SellerIsLiquidatable()",
  "error UnhealthyBorrower()",
  "error TakerUnauthorized()",
  "error OfferExpired()",
  "error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)",
  "error ERC20InsufficientAllowance(address spender, uint256 allowance, uint256 needed)",
]);

function revertName(error: ContractFunctionRevertedError) {
  if (error.data?.errorName) return error.data.errorName;
  if (!error.raw) return;
  try {
    return decodeErrorResult({ abi: settlementErrors, data: error.raw })
      .errorName;
  } catch {
    return;
  }
}

const revertMessages: Record<string, string> = {
  OutsideWindow:
    "This quote is outside its fill window. Refresh the book and choose an active quote.",
  QuoteCancelled: "The maker cancelled this quote. Refresh the book.",
  BudgetExceeded:
    "The remaining quote capacity is below your requested amount. Refresh the book or reduce the size.",
  CollateralBudgetExceeded:
    "The quote has insufficient collateral capacity for this fill.",
  ContinuousFeeAboveCap:
    "The market fee now exceeds the quote’s limit. Refresh the book.",
  PriceBound:
    "The settlement would exceed your price limit. Refresh the quote to review the new amount.",
  OfferExpired:
    "This quote expired. Refresh the book and select an active quote.",
  TakerUnauthorized: "Authorize TermProduct before filling this quote.",
  InvalidTaker: "This quote is restricted to another wallet.",
  UnauthorizedFill:
    "The wallet or maker has not authorized settlement. Recheck the approval and quote.",
  OppositePosition:
    "This wallet already holds the opposite side of the market.",
  InvalidBlueFunding:
    "The maker’s Morpho Blue funding is unavailable for this quote.",
  InvalidSignature: "The maker’s signature no longer matches this quote.",
  SellerIsLiquidatable:
    "This borrow would exceed the collateral limit. Increase collateral or reduce the loan amount.",
  UnhealthyBorrower:
    "This borrow would exceed the collateral limit. Increase collateral or reduce the loan amount.",
  ERC20InsufficientBalance:
    "The wallet has insufficient tokens for this transaction. Fund the wallet or reduce the amount.",
  ERC20InsufficientAllowance:
    "The token allowance is too low. Approve the token and try again.",
};

export function transactionError(
  error: unknown,
): Exclude<TransactionState, { phase: "review" }> {
  if (error instanceof ReceiptError) {
    return {
      phase: error.reverted ? "failed" : "unknown",
      hash: error.hash,
      stepLabel: error.stepLabel,
      detail: error.message,
    };
  }
  if (error instanceof BaseError) {
    if (error.walk((cause) => cause instanceof UserRejectedRequestError))
      return {
        phase: "rejected",
        detail:
          "The wallet declined the request. You can review and try again.",
      };
    if (error.walk((cause) => cause instanceof InsufficientFundsError))
      return {
        phase: "failed",
        detail: "The wallet has insufficient ETH to pay for gas.",
      };
    const revert = error.walk(
      (cause) => cause instanceof ContractFunctionRevertedError,
    );
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revertName(revert);
      return {
        phase: "failed",
        detail:
          (name ? revertMessages[name] : undefined) ??
          revert.reason ??
          (name
            ? `The contract reverted (${name}).`
            : "The contract simulation reverted. Check the position or refresh the quote before trying again."),
      };
    }
    return { phase: "failed", detail: error.shortMessage.split("\n")[0] };
  }
  return {
    phase: "failed",
    detail:
      error instanceof Error
        ? error.message.split("\n")[0]
        : "Something went wrong. Try again.",
  };
}
