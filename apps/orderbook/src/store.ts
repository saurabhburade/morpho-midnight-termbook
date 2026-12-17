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
        ),
      );
      const signed = parseSignedQuote(raw);
      const publication: Publication | undefined = raw.publication
        ? {
            receivedAt: uint(raw.publication.receivedAt, 64),
            blockNumber: uint(raw.publication.blockNumber, 64),
            timestamp: uint(raw.publication.timestamp, 64),
          }
        : undefined;
      return { signed, ...(publication ? { publication } : {}) };
    } catch (error) {
      if (hasCode(error, "ENOENT")) return null;
      throw error;
    }
  }

  async get(digest: Hex): Promise<SignedQuote | null> {
    return (await this.entry(digest))?.signed ?? null;
  }

  async all() {
    const files = await readdir(this.directory).catch((error: unknown) => {
      if (hasCode(error, "ENOENT")) return [];
      throw error;
    });
    return Promise.all(
      files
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
}
