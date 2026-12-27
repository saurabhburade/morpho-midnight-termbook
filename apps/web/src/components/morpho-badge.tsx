import { createElement } from "react";

function styleBadge(badge: HTMLElement | null) {
  if (!badge) return;

  // The script defines the element asynchronously and styles its shadow DOM.
  void customElements.whenDefined("powered-by-morpho").then(() => {
    if (!badge.isConnected) return;

    const shadow = badge.shadowRoot;
    const trigger = shadow?.querySelector<HTMLElement>(
      ".powered-by-morpho--trigger",
    );
    const tooltip = shadow?.querySelector<HTMLElement>('[role="tooltip"]');
    const paragraph = tooltip?.querySelector<HTMLElement>(
      ".powered-by-morpho--tooltip-main-paragraph",
    );
    if (!trigger || !tooltip || !paragraph) return;

    trigger.style.zoom = "0.75";
    tooltip.style.bottom = "calc(100% + 6px)";
    paragraph.style.font =
      "var(--text-caption)/var(--text-caption--line-height) var(--font-inter)";
  });
}

export function MorphoBadge({ theme }: { theme: "light" | "dark" }) {
  return createElement("powered-by-morpho", {
    theme,
    placement: "bottom-right",
    ref: styleBadge,
  });
}
