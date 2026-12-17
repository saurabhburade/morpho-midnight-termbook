import { zeroAddress, type Hex } from "viem";
import {
  WAD,
  ceilDiv,
  unitsForCap,
  type SignedQuote,
} from "../../../packages/sdk/src/index.ts";
import type { Book } from "./book.ts";

type Row = Awaited<ReturnType<Book["list"]>>["bids"][number];
type Terms = Pick<
  Row,
  | "maker"
  | "allowedTaker"
  | "unitPrice"
  | "settlementFee"
  | "estimatedUnits"
  | "collateralUnits"
  | "remaining"
  | "tenor"
  | "buy"
>;
export type Relay = (
  book: Book,
  bid: SignedQuote,
  ask: SignedQuote,
  units: bigint,
) => Promise<Hex>;

const min = (a: bigint, b: bigint) => (a < b ? a : b);

// Mirror Midnight's bid settlement. The ask cap is denominated in proceeds,
// so a better bid can consume the same principal with fewer debt units.
export function matchUnits(bid: Terms, ask: Terms) {
  const net = bid.unitPrice - bid.settlementFee;
  if (
    !bid.buy ||
    ask.buy ||
    bid.tenor !== ask.tenor ||
    bid.maker === ask.maker ||
    (bid.allowedTaker !== zeroAddress && bid.allowedTaker !== ask.maker) ||
    (ask.allowedTaker !== zeroAddress && ask.allowedTaker !== bid.maker) ||
    net <= 0n ||
    net < ask.unitPrice
  )
    return 0n;
  const cap = unitsForCap(ask.remaining, net, false);
  const units = min(cap, min(bid.estimatedUnits, ask.collateralUnits));
  const proceeds = (units * net) / WAD;
  return ceilDiv(proceeds * WAD, net);
}

export function createMatcher(relay: Relay) {
  // One relay account submits transactions across all local products.
  let queue = Promise.resolve();
  return (book: Book, id: Hex, signed: SignedQuote) => {
    const job = queue.then(async () => {
      const hashes: Hex[] = [];
      const skipped = new Set<Hex>();
      let failed = false;
      for (;;) {
        const { bids, asks, snapshot } = await book.list(
          signed.quote.tenor,
          book.deployment.template,
        );
        if (snapshot.stale) throw new Error("Stale order book");
        const buy = signed.quote.buy;
        const incoming = (buy ? bids : asks).find((row) => row.id === id);
        if (!incoming?.estimatedUnits) break;
        const candidates = (buy ? asks : bids).filter(
          (row) => !skipped.has(row.id),
        );
        candidates.sort((a, b) => {
          if (a.tick !== b.tick) return buy ? a.tick - b.tick : b.tick - a.tick;
          if (a.publishedBlock !== b.publishedBlock)
            return a.publishedBlock < b.publishedBlock ? -1 : 1;
          if (a.receivedAt !== b.receivedAt)
            return a.receivedAt < b.receivedAt ? -1 : 1;
          return a.id.localeCompare(b.id);
        });
        let matched = false;
        for (const other of candidates) {
          const units = buy
            ? matchUnits(incoming, other)
            : matchUnits(other, incoming);
          if (!units) continue;
          const opposite = await book.store.get(other.id);
          if (!opposite) continue;
          try {
            const hash = await relay(
              book,
              buy ? signed : opposite,
              buy ? opposite : signed,
              units,
            );
            hashes.push(hash);
            matched = true;
            break; // Re-read both budgets and allowances at the new block.
          } catch (error) {
            if (!(error instanceof RejectedMatch)) throw error;
            skipped.add(other.id);
            failed = true;
          }
        }
        if (!matched) break;
      }
      return { hashes, failed };
    });
    queue = job.then(
      () => {},
      () => {},
    );
    return job;
  };
}

// Only a definite simulation rejection may be skipped. Stop on an unknown receipt.
export class RejectedMatch extends Error {}
