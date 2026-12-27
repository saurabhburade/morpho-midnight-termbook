import { type ComponentProps, type ReactNode, useState } from "react";
import { formatTokenAmount, type Side } from "./market";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { MotionActionTabs } from "@/components/motion-action-tabs";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Token } from "./token";

export type OrderType = "limit" | "market";
export function AmountInput({
  value,
  onChange,
  ...props
}: Omit<ComponentProps<typeof InputGroupInput>, "value" | "onChange"> & {
  value: string;
  onChange: (value: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const label =
    !editing && /^\d+(\.\d+)?$/.test(value) ? formatTokenAmount(value) : value;
  return (
    <InputGroupInput
      {...props}
      inputMode="decimal"
      autoComplete="off"
      placeholder="0.00"
      value={label}
      title={label !== value ? value : undefined}
      onFocus={() => setEditing(true)}
      onBlur={() => setEditing(false)}
      onChange={(event) => {
        const next = event.target.value;
        if (/^\d*(\.\d*)?$/.test(next)) onChange(next);
        else if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(next))
          onChange(next.replaceAll(",", ""));
      }}
    />
  );
}

export function TicketAmount({
  id,
  label,
  labelAccessory,
  symbol,
  chainId,
  address,
  value,
  onChange,
  disabled,
  balance,
  accessory,
  invalid,
  describedBy,
}: {
  id: string;
  label: string;
  labelAccessory?: ReactNode;
  symbol: string;
  chainId?: number;
  address?: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  balance?: ReactNode;
  accessory?: ReactNode;
  invalid?: boolean;
  describedBy?: string;
}) {
  return (
    <Field className="field">
      {labelAccessory ? (
        <div className="flex flex-wrap items-center justify-between gap-x-2">
          <FieldLabel htmlFor={id}>{label}</FieldLabel>
          {labelAccessory}
        </div>
      ) : (
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
      )}
      {balance}
      <InputGroup className="amount-input" variant="amount">
        <AmountInput
          id={id}
          value={value}
          disabled={disabled}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          onChange={onChange}
        />
        <InputGroupAddon align="inline-end">
          {symbol ? (
            <>
              <Token
                chainId={chainId}
                address={address}
                symbol={symbol}
                size="sm"
              />
              <span>{symbol}</span>
            </>
          ) : (
            <span className="market-placeholder" />
          )}
          {accessory}
        </InputGroupAddon>
      </InputGroup>
    </Field>
  );
}

export function OrderTicket({
  side,
  setSide,
  orderType,
  setOrderType,
  busy,
  children,
}: {
  side: Side;
  setSide: (side: Side) => void;
  orderType: OrderType;
  setOrderType: (type: OrderType) => void;
  busy?: string;
  children: ReactNode;
}) {
  const reducedMotion = useReducedMotion();
  return (
    <section className="terminal-ticket" aria-label="Order ticket">
      <div className="terminal-section-heading ticket-heading">
        <MotionActionTabs
          className="ticket-side-tabs"
          label="Fill side"
          panelId="fill-side-panel"
          value={side}
          options={[
            { value: "lend", label: "Lend" },
            { value: "borrow", label: "Borrow" },
          ]}
          disabled={!!busy}
          onChange={setSide}
        />
      </div>
      <div className="ticket-content">
        <div className="ticket-order-switch">
          <MotionActionTabs<OrderType>
            label="Order type"
            panelId="order-type-panel"
            className="order-type-tabs"
            value={orderType}
            options={[
              { value: "market", label: "Market" },
              { value: "limit", label: "Limit" },
            ]}
            disabled={!!busy}
            onChange={setOrderType}
          />
        </div>
        <div
          id="fill-side-panel"
          role="tabpanel"
          aria-labelledby={`fill-side-panel-tab-${side}`}
        >
          <div
            id="order-type-panel"
            role="tabpanel"
            aria-labelledby={`order-type-panel-tab-${orderType}`}
          >
            <AnimatePresence initial={false} mode="wait">
              <motion.div
                key={orderType}
                initial={{ opacity: 0, y: reducedMotion ? 0 : 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: reducedMotion ? 0 : -4 }}
                transition={{
                  duration: reducedMotion ? 0 : 0.15,
                  ease: "easeOut",
                }}
              >
                {children}
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
      </div>
    </section>
  );
}
