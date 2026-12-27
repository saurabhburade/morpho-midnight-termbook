import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { page } from "vitest/browser";
import { TransactionDialog } from "./transaction-dialog";
import "./style.css";
import "./terminal.css";

const warning =
  "This closes the remaining quote capacity. Existing positions follow their original terms.";
const keep =
  "Unused funds stay in Morpho Blue until you withdraw them. You can reuse the available balance for a new Blue-funded quote.";
const withdraw =
  "Confirm cancellation, then confirm a separate withdrawal of the full Blue deposit to your wallet. Withdrawal requires available Blue liquidity and no other open quotes using this deposit.";

it.each([900, 360])(
  "resizes the notice in both directions at %ipx",
  async (width) => {
    await page.viewport(width, 720);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const noop = () => {};

    function render(warningDetail: string) {
      flushSync(() =>
        root.render(
          <TransactionDialog
            open
            title="Cancel quote"
            className="cancel-quote-dialog"
            state={{ phase: "review" }}
            chainId={8453}
            busy={false}
            summary={[]}
            warning={warning}
            warningDetail={warningDetail}
            onClose={noop}
            onConfirm={noop}
            onDone={noop}
            doneLabel="Done"
          />,
        ),
      );
    }

    try {
      render(keep);
      const notice = document.querySelector<HTMLElement>(".review-notice");
      const grid = notice?.querySelector<HTMLElement>(".morphing-text");
      const body = notice?.closest<HTMLElement>(".modal-body");
      if (!notice || !grid || !body)
        throw new Error("Missing cancellation notice");
      await expect
        .poll(() => grid.parentElement?.style.height)
        .toMatch(/^\d+px$/);
      const initialHeight = notice.offsetHeight;
      const initialTextHeight = grid.offsetHeight;
      const shared = notice.querySelector(":scope > span")?.firstChild;

      for (const detail of [withdraw, keep]) {
        const previous = notice.offsetHeight;
        render(detail);
        const target = initialHeight + grid.offsetHeight - initialTextHeight;
        const [min, max] = [previous, target].sort((a, b) => a - b);
        expect(max).toBeGreaterThan(min);
        expect(notice.offsetHeight).toBe(previous);
        expect(notice.querySelector(":scope > span")?.firstChild).toBe(shared);
        let bodyHeightLag = 0;
        const record = () => {
          bodyHeightLag = Math.max(
            bodyHeightLag,
            body.scrollHeight - body.clientHeight,
          );
          return notice.offsetHeight;
        };
        await expect
          .poll(record, { interval: 16 })
          .toSatisfy((height) => min < height && height < max);
        await expect.poll(record, { interval: 16 }).toBe(target);
        expect(bodyHeightLag).toBe(0);
        expect(grid.querySelector(".sr-only")?.textContent).toBe(detail);
      }
    } finally {
      root.unmount();
      container.remove();
    }
  },
);
