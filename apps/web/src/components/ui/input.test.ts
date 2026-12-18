import type { ChangeEvent } from "react";
import { describe, expect, it, vi } from "vitest";
import { Input } from "./input";

vi.mock("@/lib/utils", () => ({ cn: () => "" }));

function change(value: string, inputMode?: "decimal" | "numeric") {
  const onChange = vi.fn();
  const input = Input({ value: "5.25", inputMode, onChange });
  const event = { target: { value } } as ChangeEvent<HTMLInputElement>;
  input.props.onChange(event);
  return { onChange, event };
}

describe("numeric input changes", () => {
  it.each(["-5.25", "-----5.25", "−5.25", "+5", "1e3", "5.2.5"])(
    "rejects invalid typed or pasted decimal %s before updating form state",
    (value) => {
      expect(change(value, "decimal").onChange).not.toHaveBeenCalled();
    },
  );

  it.each(["", ".", ".5", "0", "0.", "0.25", "1,000.25"])(
    "preserves decimal editing and grouped amounts: %s",
    (value) => {
      const { onChange, event } = change(value, "decimal");
      expect(onChange).toHaveBeenCalledExactlyOnceWith(event);
    },
  );

  it("restricts integer keyboards to non-negative whole numbers", () => {
    expect(change("-5", "numeric").onChange).not.toHaveBeenCalled();
    expect(change("5.25", "numeric").onChange).not.toHaveBeenCalled();
    expect(change("25", "numeric").onChange).toHaveBeenCalledOnce();
  });

  it("leaves ordinary text fields unrestricted", () => {
    const { onChange, event } = change("USDC-WETH");
    expect(onChange).toHaveBeenCalledExactlyOnceWith(event);
  });
});
