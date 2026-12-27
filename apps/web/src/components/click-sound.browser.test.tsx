import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { selectSound } from "@/lib/sounds/select";
import { ClickSoundProvider, ClickSoundToggle } from "./click-sound";
import { Tabs, TabsList, TabsTrigger } from "./motion/tabs";

it("plays one sound per click and remembers when muted", async () => {
  const storageKey = "midnight-click-sounds";
  const saved = localStorage.getItem(storageKey);
  localStorage.removeItem(storageKey);
  const play = vi.spyOn(selectSound, "play").mockImplementation(() => {});
  const container = document.createElement("div");
  document.body.append(container);

  function mount() {
    const root = createRoot(container);
    flushSync(() =>
      root.render(
        <ClickSoundProvider>
          <ClickSoundToggle />
          <button type="button">Action</button>
          <p>Page text</p>
          <label htmlFor="sound-test-checkbox">Choice</label>
          <input id="sound-test-checkbox" type="checkbox" />
          <Tabs defaultValue="first">
            <TabsList>
              <TabsTrigger value="first">First tab</TabsTrigger>
              <TabsTrigger value="second">Second tab</TabsTrigger>
            </TabsList>
          </Tabs>
        </ClickSoundProvider>,
      ),
    );
    return root;
  }

  let root = mount();
  const toggle = page.getByRole("button", { name: "Click sounds" });
  const action = page.getByRole("button", { name: "Action" });
  const second = page.getByRole("tab", { name: "Second tab" });

  try {
    await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
    expect(play).not.toHaveBeenCalled();

    await action.click();
    await page.getByText("Page text").click();
    await page.getByText("Choice").click();
    await expect.element(page.getByRole("checkbox")).toBeChecked();
    await second.click();
    expect(play).toHaveBeenCalledTimes(4);

    await userEvent.keyboard("{ArrowLeft}");
    await expect
      .element(page.getByRole("tab", { name: "First tab" }))
      .toHaveAttribute("aria-selected", "true");
    expect(play).toHaveBeenCalledTimes(5);

    await toggle.click();
    await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
    await action.click();
    expect(play).toHaveBeenCalledTimes(5);

    root.unmount();
    root = mount();
    await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
    await toggle.click();
    await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
    await action.click();
    expect(play).toHaveBeenCalledTimes(6);
  } finally {
    root.unmount();
    container.remove();
    play.mockRestore();
    if (saved === null) localStorage.removeItem(storageKey);
    else localStorage.setItem(storageKey, saved);
  }
});
