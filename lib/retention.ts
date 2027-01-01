// 使わなくなった run の台の退避を消すときの、候補の選び方と上限（docs/10-containers.md の「退避を消す」）。
// 消すのは台で（lib/backup.ts の remove）、順番を決めるのは台帳（durable-objects/workspace.ts）である
import { isRunUnit } from "./runs";

export const RUN_BACKUP_DAYS = 14;
/** 候補を探す間隔と、1回に台へ頼む数 */
export const REMOVE_EVERY_MS = 3_600_000;
export const REMOVE_PER_SWEEP = 10;
/** R2 の一覧を読むページの上限。1ページは1000件 */
const LIST_PAGES = 10;
const RUN_PREFIX = "workspaces/run-";

export const retentionMs = (env: Record<string, unknown>) => {
  const days = Number(env.RUN_BACKUP_DAYS);
  return (Number.isFinite(days) && days >= 1 ? days : RUN_BACKUP_DAYS) * 24 * 3_600_000;
};

/**
 * 一番新しい物が before より前に置かれた run の台。run の記録は古いものから忘れるので（KEEP_RUNS）、R2 の一覧から探す
 */
export async function oldRunUnits(bucket: R2Bucket, before: number): Promise<string[]> {
  const newest = new Map<string, number>();
  let cursor: string | undefined;
  for (let page = 0; page < LIST_PAGES; page++) {
    const r = await bucket.list({ prefix: RUN_PREFIX, ...(cursor ? { cursor } : {}) });
    for (const o of r.objects) {
      const id = o.key.split("/")[1];
      if (isRunUnit(id)) newest.set(id, Math.max(newest.get(id) ?? 0, o.uploaded.getTime()));
    }
    if (!r.truncated) break;
    cursor = r.cursor;
  }
  return [...newest].filter(([, at]) => at < before).map(([id]) => id);
}
