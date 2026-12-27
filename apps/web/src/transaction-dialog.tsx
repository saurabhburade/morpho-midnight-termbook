import { CircleCheck, CircleAlert, CircleX, LoaderCircle } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ConfirmationDialog } from "@/components/confirmation-dialog";
import { InlineNotice } from "@/components/inline-notice";
import { MorphingText } from "@/components/morphing-text";
import { Token } from "./token";
import { short } from "./market";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { Hex } from "viem";
import { base, mainnet } from "viem/chains";
import type { TransactionState } from "./transaction";

const phases = {
  preparing: { title: "Preparing transaction", label: "Preparing" },
  approving: { title: "Token approval", label: "Awaiting signature" },
  signing: { title: "Confirm in wallet", label: "Awaiting signature" },
  confirming: { title: "Transaction", label: "Confirming" },
  syncing: { title: "Transaction", label: "Confirmed" },
  success: { title: "Transaction", label: "Completed" },
  failed: { title: "Transaction", label: "Failed" },
  rejected: { title: "Wallet request", label: "Declined" },
  unknown: { title: "Transaction", label: "Status unknown" },
};

function StatusIcon({
  state,
}: {
  state: "active" | "done" | "failed" | "warning";
}) {
  const reducedMotion = useReducedMotion();
  const Icon = {
    active: LoaderCircle,
    done: CircleCheck,
    failed: CircleX,
    warning: CircleAlert,
  }[state];
  return (
    <span className="transaction-status-icon" aria-hidden="true">
      <AnimatePresence initial={false}>
        <motion.span
          key={state}
          initial={
            reducedMotion
              ? false
              : { opacity: 0, scale: 0.25, filter: "blur(4px)" }
          }
          animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
          exit={{ opacity: 0, scale: 0.25, filter: "blur(4px)" }}
          transition={{
            type: "spring",
            duration: reducedMotion ? 0 : 0.3,
            bounce: 0,
          }}
        >
          <Icon size={18} />
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

function TransactionHash({ hash, chainId }: { hash: Hex; chainId: number }) {
  const explorer =
    chainId === base.id
      ? base.blockExplorers.default
      : chainId === mainnet.id
        ? mainnet.blockExplorers.default
        : undefined;
  const label = <code title={hash}>{short(hash)}</code>;
  return explorer ? (
    <a
      className="transaction-hash-link"
      href={`${explorer.url}/tx/${hash}`}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Open transaction ${short(hash)} on ${explorer.name} (new tab)`}
    >
      {label}
    </a>
  ) : (
    label
  );
}

export function TransactionStatus({
  state,
  chainId,
}: {
  state: TransactionState;
  chainId: number;
}) {
  const reducedMotion = useReducedMotion();
  const layoutTransition = {
    duration: reducedMotion ? 0 : 0.25,
    ease: "easeOut" as const,
  };
  if (state.phase === "review") return null;
  const failed = state.phase === "failed" || state.phase === "rejected";
  const warning = state.phase === "unknown";
  const done = state.phase === "success" || state.phase === "syncing";
  const status = failed
    ? "failed"
    : warning
      ? "warning"
      : done
        ? "done"
        : "active";
  const current = phases[state.phase];
  return (
    <section
      className="transaction-status"
      data-phase={state.phase}
      role={failed ? "alert" : "status"}
      aria-label="Transaction progress"
      aria-atomic="true"
    >
      <ol className="transaction-steps">
        <AnimatePresence initial={false}>
          {state.completedSteps?.map((step) => (
            <motion.li
              layout="position"
              key={step.hash}
              data-state="done"
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={layoutTransition}
            >
              <StatusIcon state="done" />
              <span className="transaction-step-name">{step.label}</span>
              <span className="transaction-step-meta">
                <TransactionHash hash={step.hash} chainId={chainId} />
                <strong>Completed</strong>
              </span>
            </motion.li>
          ))}
        </AnimatePresence>
        <motion.li
          layout="position"
          transition={layoutTransition}
          data-state={status}
          title={state.detail}
        >
          <StatusIcon state={status} />
          <span className="transaction-step-name">
            <MorphingText
              text={state.stepLabel ?? current.title}
              shimmer={status === "active"}
            />
          </span>
          <span className="transaction-step-meta">
            {state.hash ? (
              <TransactionHash hash={state.hash} chainId={chainId} />
            ) : null}
            <strong>
              <MorphingText
                text={current.label}
                shimmer={status === "active"}
              />
            </strong>
          </span>
        </motion.li>
      </ol>
      <AnimatePresence initial={false}>
        {failed || warning ? (
          <motion.div
            key="detail"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={layoutTransition}
            className="transaction-detail"
            data-tone={failed ? "error" : "warning"}
          >
            {state.detail}
          </motion.div>
        ) : null}
      </AnimatePresence>
      {!failed && !warning ? <p className="sr-only">{state.detail}</p> : null}
    </section>
  );
}

export type TransactionHero = {
  label: string;
  amount: string;
  symbol: string;
};

export type TransactionSummaryItem = {
  label: string;
  value: ReactNode;
  valueClassName?: string;
};

// Measure the natural content, then animate its container without scaling text.
// The tab row remains outside this region so its underline stays on the row.
function PositionPanel({
  panel,
  children,
}: {
  panel: { id: string; labelledBy: string };
  children: ReactNode;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number>();
  const reducedMotion = useReducedMotion();
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const measure = () => setHeight(content.offsetHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);
  return (
    <motion.div
      role="tabpanel"
      id={panel.id}
      aria-labelledby={panel.labelledBy}
      tabIndex={0}
      className="position-manage-panel"
      initial={false}
      animate={{ height: reducedMotion ? "auto" : (height ?? "auto") }}
      transition={{ duration: reducedMotion ? 0 : 0.25, ease: "easeOut" }}
    >
      <div ref={contentRef}>{children}</div>
    </motion.div>
  );
}

export function TransactionDialog({
  open,
  title,
  className,
  state,
  chainId,
  busy,
  summary,
  hero,
  warning,
  warningDetail,
  onClose,
  onCloseComplete,
  onConfirm,
  onDone,
  doneLabel,
  confirmLabel = "Confirm",
  dismissLabel,
  children,
  actionDisabled = false,
  navigation,
  summaryPanel,
  summaryRows,
}: {
  open: boolean;
  title: string;
  className?: string;
  state: TransactionState;
  chainId: number;
  busy: boolean;
  summary: TransactionSummaryItem[];
  hero?: TransactionHero;
  warning?: string;
  warningDetail?: string;
  onClose: () => void;
  onCloseComplete?: () => void;
  onConfirm: () => void;
  onDone: () => void;
  doneLabel: string;
  confirmLabel?: string;
  dismissLabel?: string;
  children?: ReactNode;
  actionDisabled?: boolean;
  navigation?: ReactNode;
  summaryPanel?: { id: string; labelledBy: string };
  summaryRows?: ReactNode;
}) {
  const reducedMotion = useReducedMotion();
  const transition = {
    duration: reducedMotion ? 0 : 0.25,
    ease: "easeOut" as const,
  };
  const phase = state.phase;
  const review = phase === "review";
  const retry = phase === "failed" || phase === "rejected";
  const done = phase === "success" || phase === "unknown";
  // The dialog follows the notice while its funding details resize.
  const noticeResizes = review && !!warning && !!warningDetail;
  const reviewNotice =
    review && warning ? (
      <InlineNotice>
        {warning}
        {warningDetail ? (
          <>
            {" "}
            <MorphingText text={warningDetail} animateHeight />
          </>
        ) : null}
      </InlineNotice>
    ) : null;
  const summaryContent = (
    <motion.div
      layout={summaryPanel ? undefined : "position"}
      transition={transition}
      className="review-summary"
      data-state={phase}
    >
      <dl className="ticket-summary">
        {summary.map(({ label, value, valueClassName }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd className={valueClassName}>{value}</dd>
          </div>
        ))}
        {summaryRows}
      </dl>
      {children}
      {summaryPanel ? (
        <>
          {reviewNotice}
          {retry ? (
            <p className="review-retry-hint">
              Review the details before submitting again.
            </p>
          ) : null}
        </>
      ) : (
        <AnimatePresence initial={false} mode="wait">
          {reviewNotice ? (
            <motion.div
              key="warning"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={transition}
            >
              {reviewNotice}
            </motion.div>
          ) : null}
          {retry ? (
            <motion.p
              key="retry"
              className="review-retry-hint"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={transition}
            >
              Review the details before submitting again.
            </motion.p>
          ) : null}
        </AnimatePresence>
      )}
    </motion.div>
  );
  return (
    <ConfirmationDialog
      open={open}
      title={title}
      className={className}
      animateBodyHeight={!noticeResizes}
      description="Verify the details before submitting this action."
      busy={busy}
      done={done}
      actionDisabled={actionDisabled || (!review && !retry)}
      confirmLabel={retry ? "Review again" : confirmLabel}
      secondaryAction={
        dismissLabel ? { label: dismissLabel, onClick: onClose } : undefined
      }
      onConfirm={onConfirm}
      onClose={onClose}
      onCloseComplete={onCloseComplete}
      successAction={{ label: doneLabel, onClick: onDone }}
      status={
        review ? undefined : (
          <TransactionStatus state={state} chainId={chainId} />
        )
      }
    >
      {navigation}
      {hero ? (
        <div className="review-hero">
          <span>{hero.label}</span>
          <div className="review-amount">
            <Token symbol={hero.symbol} size="lg" />
            <strong className="tabular-nums">
              <MorphingText text={`${hero.amount} ${hero.symbol}`} />
            </strong>
          </div>
        </div>
      ) : null}
      {summaryPanel ? (
        <PositionPanel panel={summaryPanel}>{summaryContent}</PositionPanel>
      ) : (
        summaryContent
      )}
    </ConfirmationDialog>
  );
}
