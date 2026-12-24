import type { Client, Transaction } from "@libsql/client";
import type { Hex } from "viem";
import {
  fixedHex,
  json,
  type SignedQuote,
} from "../../../packages/sdk/src/index.ts";
import { parseEntry, type Publication, type QuoteRepository } from "./store.ts";

// Fixed width decimal text preserves unsigned uint64 ordering beyond SQLite INTEGER.
const timeKey = (value: bigint) => value.toString().padStart(20, "0");
type Entry = ReturnType<typeof parseEntry> & { id: Hex };

export class LibsqlStore implements QuoteRepository {
  readonly directory: string;
  private db: Client | Transaction;
  private cache?: { until: number; rows: Entry[] };
  private version = 0;

  private constructor(db: Client | Transaction, scope: string) {
    this.directory = scope;
    this.db = db;
  }

  static async open(db: Client | Transaction, scope: string) {
    await db.execute(
      `CREATE TABLE IF NOT EXISTS term_quotes (
        scope TEXT NOT NULL, digest TEXT NOT NULL, payload TEXT NOT NULL,
        expiry TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(scope,digest))`,
    );
    await db.execute(
      "CREATE INDEX IF NOT EXISTS term_expiry ON term_quotes(scope,archived,expiry)",
    );
    return new LibsqlStore(db, scope);
  }

  // Startup only. Include unexpired quotes even after a market is removed from display.
  static async outstandingMarkets(
    db: Client | Transaction,
    prefix: string,
    now: bigint,
  ) {
    await LibsqlStore.open(db, prefix);
    const { rows } = await db.execute({
      sql: "SELECT DISTINCT scope FROM term_quotes WHERE scope GLOB ? AND expiry>=?",
      args: [prefix + "*", timeKey(now)],
    });
    return rows.map((row) =>
      fixedHex(String(row.scope).slice(prefix.length), 32),
    );
  }

  private invalidate() {
    this.version++;
    this.cache = undefined;
  }

  async put(id: Hex, signed: SignedQuote, publication?: Publication) {
    try {
      const result = await this.db.execute({
        sql: "INSERT INTO term_quotes(scope,digest,payload,expiry) VALUES(?,?,?,?) ON CONFLICT(scope,digest) DO NOTHING",
        args: [
          this.directory,
          fixedHex(id, 32),
          json({ ...signed, publication }),
          timeKey(signed.quote.expiry),
        ],
      });
      return result.rowsAffected === 1;
    } finally {
      this.invalidate();
    }
  }

  async get(id: Hex) {
    const { rows } = await this.db.execute({
      sql: "SELECT payload FROM term_quotes WHERE scope=? AND digest=?",
      args: [this.directory, fixedHex(id, 32)],
    });
    return rows.length
      ? parseEntry(JSON.parse(String(rows[0].payload))).signed
      : null;
  }

  async all() {
    return this.scan(false);
  }

  private async scan(active: boolean) {
    const result: Entry[] = [];
    let after = "";
    for (;;) {
      const { rows } = await this.db.execute({
        sql: `SELECT digest,payload FROM term_quotes WHERE scope=? AND digest>? ${active ? "AND archived=0" : ""} ORDER BY digest LIMIT 500`,
        args: [this.directory, after],
      });
      for (const row of rows) {
        after = String(row.digest);
        result.push({
          id: fixedHex(after, 32),
          ...parseEntry(JSON.parse(String(row.payload))),
        });
      }
      if (rows.length < 500) return result;
    }
  }

  async active(timestamp: bigint) {
    const version = this.version;
    let rows =
      this.cache && this.cache.until > Date.now() ? this.cache.rows : undefined;
    if (!rows) {
      rows = await this.scan(true);
      // An older in-flight scan must never repopulate a cache invalidated by a write.
      if (version === this.version && rows.length <= 2000)
        this.cache = { rows, until: Date.now() + 5000 };
    }
    return rows.filter(({ signed }) => signed.quote.expiry >= timestamp);
  }

  private async archive(timestamp: bigint, expired: boolean) {
    try {
      const result = await this.db.execute({
        sql: `UPDATE term_quotes SET archived=? WHERE scope=? AND archived=? AND expiry ${expired ? "<" : ">="} ?`,
        args: [
          Number(expired),
          this.directory,
          Number(!expired),
          timeKey(timestamp),
        ],
      });
      if (result.rowsAffected) this.invalidate();
      return result.rowsAffected;
    } catch (error) {
      this.invalidate();
      throw error;
    }
  }
  archiveExpired(timestamp: bigint) {
    return this.archive(timestamp, true);
  }
  async restoreUnexpired(timestamp: bigint) {
    await this.archive(timestamp, false);
  }
}
