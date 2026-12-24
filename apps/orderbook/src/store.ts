import { randomUUID } from "node:crypto";
import {
  link,
  mkdir,
  readdir,
  readFile,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import {
  type SignedQuote,
  fixedHex,
  json,
  parseSignedQuote,
  uint,
} from "../../../packages/sdk/src/index.ts";
import type { Hex } from "viem";

function hasCode(error: unknown, code: string) {
  return error instanceof Error && "code" in error && error.code === code;
}

export type Publication = {
  receivedAt: bigint;
  blockNumber: bigint;
  timestamp: bigint;
};

export class QuoteStore {
  readonly directory: string;

  constructor(directory: string) {
    this.directory = directory;
  }

  async put(digest: Hex, signed: SignedQuote, publication?: Publication) {
    if (await this.get(digest)) return false;
    await mkdir(this.directory, { recursive: true });
    const destination = join(this.directory, `${fixedHex(digest, 32)}.json`);
    const pending = join(this.directory, `.${randomUUID()}.tmp`);
    await writeFile(pending, `${json({ ...signed, publication })}\n`, {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    try {
      await link(pending, destination);
      return true;
    } catch (error) {
      if (hasCode(error, "EEXIST")) return false;
      throw error;
    } finally {
      await unlink(pending);
    }
  }

  private async entry(digest: Hex) {
    try {
      const raw = JSON.parse(
        await readFile(
          join(this.directory, `${fixedHex(digest, 32)}.json`),
          "utf8",
        ).catch((error: unknown) => {
          if (!hasCode(error, "ENOENT")) throw error;
          return readFile(
            join(this.directory, "archive", `${fixedHex(digest, 32)}.json`),
            "utf8",
          );
        }),
      );
      return parseEntry(raw);
    } catch (error) {
      if (hasCode(error, "ENOENT")) return null;
      throw error;
    }
  }

  async get(digest: Hex): Promise<SignedQuote | null> {
    return (await this.entry(digest))?.signed ?? null;
  }

  private async files(directory: string) {
    return readdir(directory).catch((error: unknown) => {
      if (hasCode(error, "ENOENT")) return [];
      throw error;
    });
  }

  private async entries(files: string[]) {
    return Promise.all(
      [...new Set(files)]
        .filter((file) => /^0x[0-9a-f]{64}\.json$/.test(file))
        .sort()
        .map(async (file) => {
          const id = fixedHex(file.slice(0, -5), 32);
          const entry = await this.entry(id);
          if (!entry) throw new Error(`Quote disappeared from store: ${id}`);
          return { id, ...entry };
        }),
    );
  }

  // History and digest lookup include archived quotes; admission replays remain
  // idempotent after restart. Active scans avoid reading the archive payloads.
  async all() {
    const [active, archived] = await Promise.all([
      this.files(this.directory),
      this.files(join(this.directory, "archive")),
    ]);
    return this.entries([...active, ...archived]);
  }

  async active(timestamp: bigint) {
    return (await this.entries(await this.files(this.directory))).filter(
      ({ signed: { quote } }) => quote.expiry >= timestamp,
    );
  }

  async restoreUnexpired(timestamp: bigint) {
    const directory = join(this.directory, "archive");
    for (const {
      id,
      signed: { quote },
    } of await this.entries(await this.files(directory))) {
      if (quote.expiry < timestamp) continue;
      const file = `${id}.json`;
      try {
        await link(join(directory, file), join(this.directory, file));
      } catch (error) {
        if (!hasCode(error, "EEXIST") && !hasCode(error, "ENOENT")) throw error;
      }
    }
  }

  async archiveExpired(timestamp: bigint) {
    const entries = await this.entries(await this.files(this.directory));
    let archived = 0;
    for (const {
      id,
      signed: { quote },
    } of entries) {
      if (quote.expiry >= timestamp) continue;
      const directory = join(this.directory, "archive");
      await mkdir(directory, { recursive: true });
      const file = `${id}.json`;
      try {
        await link(join(this.directory, file), join(directory, file));
      } catch (error) {
        if (!hasCode(error, "EEXIST") && !hasCode(error, "ENOENT")) throw error;
      }
      try {
        await unlink(join(this.directory, file));
        archived++;
      } catch (error) {
        if (!hasCode(error, "ENOENT")) throw error;
      }
    }
    return archived;
  }
}

export function parseEntry(raw: { publication?: Record<string, unknown> }) {
  const signed = parseSignedQuote(raw);
  const publication: Publication | undefined = raw.publication
    ? {
        receivedAt: uint(raw.publication.receivedAt, 64),
        blockNumber: uint(raw.publication.blockNumber, 64),
        timestamp: uint(raw.publication.timestamp, 64),
      }
    : undefined;
  return { signed, ...(publication ? { publication } : {}) };
}
export type QuoteRepository = Pick<QuoteStore, keyof QuoteStore>;
