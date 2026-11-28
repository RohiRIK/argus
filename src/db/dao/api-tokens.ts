import { desc, eq } from "drizzle-orm";
import { getDb } from "../client";
import { apiTokens, type ApiToken } from "../schema";

const nowIso = () => new Date().toISOString();

/** Safe-to-show token fields (never the hash). */
export type ApiTokenSummary = Omit<ApiToken, "tokenHash">;

const summaryColumns = {
  id: apiTokens.id,
  name: apiTokens.name,
  prefix: apiTokens.prefix,
  role: apiTokens.role,
  createdBy: apiTokens.createdBy,
  createdAt: apiTokens.createdAt,
  expiresAt: apiTokens.expiresAt,
  lastUsedAt: apiTokens.lastUsedAt,
  revokedAt: apiTokens.revokedAt,
  revokedBy: apiTokens.revokedBy,
};

export const apiTokensDao = {
  list(): ApiTokenSummary[] {
    return getDb().select(summaryColumns).from(apiTokens).orderBy(desc(apiTokens.createdAt)).all();
  },

  findById(id: string): ApiTokenSummary | undefined {
    return getDb().select(summaryColumns).from(apiTokens).where(eq(apiTokens.id, id)).get();
  },

  findByHash(tokenHash: string): ApiToken | undefined {
    return getDb().select().from(apiTokens).where(eq(apiTokens.tokenHash, tokenHash)).get();
  },

  create(input: Pick<ApiToken, "name" | "prefix" | "tokenHash" | "role" | "createdBy" | "expiresAt">): ApiTokenSummary {
    const id = crypto.randomUUID();
    getDb()
      .insert(apiTokens)
      .values({ ...input, id, createdAt: nowIso() })
      .run();
    return this.findById(id)!;
  },

  touch(id: string, at: string = nowIso()): void {
    getDb().update(apiTokens).set({ lastUsedAt: at }).where(eq(apiTokens.id, id)).run();
  },

  revoke(id: string, by: string | null, at: string = nowIso()): ApiTokenSummary | undefined {
    getDb().update(apiTokens).set({ revokedAt: at, revokedBy: by }).where(eq(apiTokens.id, id)).run();
    return this.findById(id);
  },
};
