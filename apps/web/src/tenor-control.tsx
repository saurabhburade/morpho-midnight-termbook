import { DAY } from "./market";

export const rollingTenors = [30 * DAY, 90 * DAY, 180 * DAY];

export function TenorControl({
  tenor,
  onChange,
  disabled = false,
  choices = rollingTenors,
}: {
  tenor: number;
  onChange: (next: number) => void;
  disabled?: boolean;
  choices?: number[];
}) {
  return (
    <div className="ticket-tenor">
      <span id="ticket-tenor-label">Tenor</span>
      <div
        className="ticket-tenor-options"
        role="radiogroup"
        aria-labelledby="ticket-tenor-label"
      >
        {choices.map((length) => (
          <label key={length}>
            <input
              type="radio"
              name="ticket-tenor"
              className="sr-only"
              checked={length === tenor}
              disabled={disabled}
              onChange={() => onChange(length)}
            />
            <span>{length / DAY}D</span>
          </label>
        ))}
      </div>
    </div>
  );
}
