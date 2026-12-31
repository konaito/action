// repo の環境変数の一覧、保存、削除。画面の API（routes/action/api/env.ts）と同じ台帳の関数と検査を通す。
// 秘密の値は受けず、持ち主が画面の欄で入れる URL を返す。値は応答、記録、エラーの文に入れない
import { z } from "zod";
import { parseRepo } from "../github";
import { msg, type Text } from "../messages";
import { checkName, ENV_NAME, type publicEnv } from "../repo-env";
import { looksLikeCredential, looksSecret } from "../secret-values";
import { attempt, changed, repoArg, tool, type AdminTool, type Kit } from "./kit";

export type RepoEnvBackend = {
  repoEnvs(): Promise<ReturnType<typeof publicEnv>[]>;
  setRepoEnv(repo: string, name: string, value: string): Promise<{ ok: true; applied: boolean; continued: number } | { ok: false; error: Text }>;
  deleteRepoEnv(repo: string, name: string, need: boolean): Promise<{ ok: boolean }>;
};

/** 画面の環境変数の欄を、repo と名前を入れた形で開く URL（lib/page.ts の showEnvEntry）。値は入れない */
export const envEntryUrl = (origin: string, repo: string, name: string) => `${origin}/action?${new URLSearchParams({ "env-repo": repo, "env-name": name })}`;

const nameArg = z.string().describe("Environment variable name, such as REPORT_URL");

export function repoEnvTools({ origin, ok, failed }: Kit, backend: RepoEnvBackend): AdminTool[] {
  const listed = async (repo: string) => (await backend.repoEnvs()).find((e) => e.repo.toLowerCase() === repo.toLowerCase());
  /** 名前の場所に値が来たときに、記録と URL とエラーの文へ写さない */
  const badName = (name: string) => (!ENV_NAME.test(name) || looksLikeCredential(name) ? msg("env_name_invalid") : null);

  return [
    tool({
      name: "list_repo_env",
      title: "List repository environment variables",
      description: "List the environment variables saved on the action app for each repository: names and when they were saved (Unix ms), and names that a session reported as missing (need). Values are never returned.",
      inputSchema: z.object({ repo: repoArg.optional() }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      run: async ({ repo }) => ok({ repos: (await backend.repoEnvs()).filter((e) => !repo || e.repo.toLowerCase() === repo.toLowerCase()) }),
    }),
    tool({
      name: "set_repo_env",
      title: "Save a repository environment variable",
      description:
        "Save an environment variable for one repository, replacing any value saved under the same name. Never pass a key, token, password or other secret as value, and never ask the user to paste one into the chat: leave value out, give the returned enterAt link to the user, then check with list_repo_env that the name is saved. value is only for settings that are not secret; values or names that look secret are refused with the same link. Saving a missing variable may continue the runs that were waiting for it.",
      inputSchema: z.object({ repo: repoArg, name: nameArg, value: z.string().optional().describe("A setting that is not secret. Leave out for secrets") }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      run: async (a) => {
        const repo = parseRepo(a.repo);
        if (!repo) return failed(msg("repo_invalid"));
        const name = a.name.trim();
        const bad = badName(name) ?? checkName(name);
        if (bad) return failed(bad);
        const enterAt = envEntryUrl(origin, repo, name);
        if (a.value === undefined) return ok({ saved: false, repo, name, enterAt });
        if (looksSecret(name, a.value)) return failed(msg("mcp_env_secret"), { enterAt });
        const value = a.value;
        const r = await attempt({ repo, name }, () => backend.setRepoEnv(repo, name, value));
        if (!r.ok) return failed(r.error);
        return changed({ repo, name }, ok({ saved: true, repo, name, applied: r.applied, continued: r.continued }));
      },
    }),
    tool({
      name: "delete_repo_env",
      title: "Delete a repository environment variable",
      description:
        "Delete a saved environment variable. The value cannot be recovered. If a running container cannot be updated, it is stopped so the old value does not stay. With need true, only remove the name from the list of missing variables.",
      inputSchema: z.object({ repo: repoArg, name: nameArg, need: z.boolean().optional().describe("true to dismiss a missing name instead of deleting a value") }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      run: async (a) => {
        const repo = parseRepo(a.repo);
        if (!repo) return failed(msg("repo_invalid"));
        const name = a.name.trim();
        const bad = badName(name);
        if (bad) return failed(bad);
        const need = a.need === true;
        const found = (await listed(repo))?.[need ? "need" : "vars"].some((v) => v.name === name);
        if (!found) return ok({ deleted: false, repo, name });
        await attempt({ repo, name }, () => backend.deleteRepoEnv(repo, name, need));
        return changed({ repo, name }, ok({ deleted: true, repo, name }));
      },
    }),
  ];
}
