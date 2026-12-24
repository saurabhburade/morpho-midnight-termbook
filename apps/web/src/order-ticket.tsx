import type { ReactNode } from "react";
import type { Side } from "./market";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { MotionActionTabs } from "@/components/motion-action-tabs";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Token } from "./token";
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
        <InputGroupInput
          id={id}
          value={value}
          placeholder="0.00"
          inputMode="decimal"
          autoComplete="off"
          disabled={disabled}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          onChange={(event) => onChange(event.target.value)}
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
  orderType: "limit" | "market";
  setOrderType: (type: "limit" | "market") => void;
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
          <MotionActionTabs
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
