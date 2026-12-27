import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { AssetFilter } from "./asset-filter";
import "./style.css";
import "./terminal.css";

it("opens the asset filter without conflicting transition styles", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const client = new QueryClient();
  const error = vi.spyOn(console, "error");
  const trigger = page.getByLabelText("Loan asset: All assets");
  const popup = page.getByRole("dialog", { name: "Loan asset filter" });

  try {
    flushSync(() =>
      root.render(
        <QueryClientProvider client={client}>
          <AssetFilter
            label="Loan asset"
            options={[]}
            selected={[]}
            onChange={() => {}}
          />
        </QueryClientProvider>,
      ),
    );

    await trigger.click();
    await expect.element(popup).toBeVisible();
    await expect.element(popup).not.toHaveAttribute("data-starting-style");
    expect(error).not.toHaveBeenCalledWith(
      expect.stringContaining("a style property during rerender"),
      "Removing",
      "transition",
      "transitionTimingFunction",
    );
    expect(getComputedStyle(popup.element()).transitionTimingFunction).toBe(
      "cubic-bezier(0.16, 1, 0.3, 1)",
    );
    expect(getComputedStyle(popup.element()).transitionDuration).toBe("0.18s");

    await userEvent.keyboard("{Escape}");
    await expect.element(popup).not.toBeInTheDocument();
    await expect.element(trigger).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(popup).toHaveAttribute("data-dropdown-instant");
    expect(getComputedStyle(popup.element()).transitionDuration).toBe("0s");
  } finally {
    root.unmount();
    client.clear();
    container.remove();
    error.mockRestore();
  }
});
