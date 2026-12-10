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
} from "../../../packages/sdk/src/index.ts";
import type { Hex } from "viem";

function hasCode(error: unknown, code: string) {
  return error instanceof Error && "code" in error && error.code === code;
}

export class QuoteStore {
  readonly directory: string;

  constructor(directory: string) {
    this.directory = directory;
  }

  async put(digest: Hex, signed: SignedQuote) {
    await mkdir(this.directory, { recursive: true });
    const destination = join(this.directory, `${fixedHex(digest, 32)}.json`);
    const pending = join(this.directory, `.${randomUUID()}.tmp`);
    await writeFile(pending, `${json(signed)}\n`, {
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

  async get(digest: Hex): Promise<SignedQuote | null> {
    try {
      return parseSignedQuote(
        JSON.parse(
          await readFile(
            join(this.directory, `${fixedHex(digest, 32)}.json`),
            "utf8",
          ),
        ),
      );
    } catch (error) {
      if (hasCode(error, "ENOENT")) return null;
      throw error;
    }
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
          const signed = await this.get(id);
          if (!signed) throw new Error(`Quote disappeared from store: ${id}`);
          return { id, signed };
        }),
    );
  }
}
