// MCP の道具が変えたことの記録（docs/06-mcp.md の「変更の記録」）。設定のチャットの変更の案（lib/settings-change.ts）とは別物。
// 値、input、メールアドレスは入れない
export const KEEP_AUDIT = 200;
const KEY = "mcpAudit";

/** repo は、repo に結び付かない変更には無い。name は、環境変数、サーバ、設定など、変えた物の名前 */
/** failed は、途中で失敗した回。変わっていないこともある */
export type AuditChange = { tool: string; repo?: string; name?: string; task?: string; run?: string; failed?: true };
/** via は、本人のログインなら "oauth"、API トークンならその id。client は User-Agent の先頭の語 */
export type AuditEntry = AuditChange & { at: number; via: string; client: string | null };

type Kv = Pick<DurableObjectStorage, "get" | "put">;

export const clientLabel = (userAgent: string | null) => /^[A-Za-z0-9._-]{1,40}(\/[A-Za-z0-9._-]{1,20})?/.exec(userAgent ?? "")?.[0] ?? null;

export const readAudit = async (kv: Kv, limit: number): Promise<AuditEntry[]> => ((await kv.get<AuditEntry[]>(KEY)) ?? []).slice(0, limit);

export async function addAudit(kv: Kv, entry: Omit<AuditEntry, "at">): Promise<void> {
  await kv.put(KEY, [{ at: Date.now(), ...entry }, ...(await readAudit(kv, KEEP_AUDIT - 1))]);
}
