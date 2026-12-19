import { useState } from "react";
import { DAY } from "./market";

export const rollingTenors = [30 * DAY, 90 * DAY, 180 * DAY];

export function TenorControl({
  tenor,
  onChange,
  disabled = false,
}: {
  tenor: number;
  onChange: (next: number) => void;
  disabled?: boolean;
}) {
  const [custom, setCustom] = useState(!rollingTenors.includes(tenor));
  const [days, setDays] = useState(tenor ? String(tenor / DAY) : "");
  return (
    <>
      <div className="ticket-tenor">
        <span id="ticket-tenor-label">Tenor</span>
        <div
          className="ticket-tenor-options"
          role="radiogroup"
          aria-labelledby="ticket-tenor-label"
        >
          {rollingTenors.map((length) => (
            <label key={length}>
              <input
                type="radio"
                name="ticket-tenor"
                className="sr-only"
                checked={!custom && length === tenor}
                disabled={disabled}
                onChange={() => {
                  setCustom(false);
                  onChange(length);
                }}
              />
              <span>{length / DAY}D</span>
            </label>
          ))}
          <label>
            <input
              type="radio"
              name="ticket-tenor"
              className="sr-only"
              checked={custom}
              disabled={disabled}
              onChange={() => {
                setDays(String(tenor / DAY));
                setCustom(true);
              }}
            />
            <span>Custom</span>
          </label>
        </div>
      </div>
      {custom ? (
        <label className="ticket-ltv">
          Custom tenor (days)
          <input
            type="number"
            min={1}
            max={36500}
            step={1}
            required
            inputMode="numeric"
            className="midnight-input"
            value={days}
            disabled={disabled}
            onFocus={(event) => event.target.select()}
            onChange={(event) => {
              const next = event.target.value;
              setDays(next);
              onChange(event.target.validity.valid ? Number(next) * DAY : 0);
            }}
          />
          {!tenor ? (
            <span role="alert">Enter 1 to 36,500 whole days.</span>
          ) : null}
        </label>
      ) : null}
    </>
  );
}
