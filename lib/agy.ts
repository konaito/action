// 定時の run で、agy を本人の Google ログインで使う台の決まり（docs/09 の「定時の run で agy を使う」）
const AGY = "agy-";
/** 台は id だけで見分ける。記録が欠けても、前の版に戻しても、ログインのある台に別の仕事を置かないため */
export const isAgyUnit = (id: string | null | undefined): boolean => id?.startsWith(AGY) === true;
/** repo ごとに1つ。GitHub の repo の名前は大文字と小文字を区別しない */
export async function agyUnitId(repo: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(repo.toLowerCase()));
  return AGY + [...new Uint8Array(hash)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type AgyTask = { repo: string; task: string };
export const AGY_TASK = /^([A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}):([a-z0-9][a-z0-9-]{0,31})$/;
/** 持ち主が action.config.json で許した repo と task。画面、MCP、コンテナからは変えられない */
export function agyTasks(env: Record<string, unknown>): AgyTask[] {
  const raw = typeof env.AGY_TASKS === "string" ? env.AGY_TASKS : "";
  return raw.split(",").flatMap((x) => {
    const m = AGY_TASK.exec(x);
    return m ? [{ repo: m[1], task: m[2] }] : [];
  });
}
export const agyAllowed = (env: Record<string, unknown>, repo: string, task: string) =>
  agyTasks(env).some((a) => a.repo.toLowerCase() === repo.toLowerCase() && a.task === task);
export const agyRepos = (env: Record<string, unknown>): string[] => [...new Map(agyTasks(env).map((a) => [a.repo.toLowerCase(), a.repo])).values()];
