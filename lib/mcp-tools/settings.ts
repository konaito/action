// 鍵の有無などの状態と、既定のモデルの道具。画面の API（routes/action/api/status.ts、model.ts）と同じ台帳の関数を通し、
// 返す項目はここで名指しする。鍵とトークンの値、GitHub のアカウント名、DO のログは返さない
import { z } from "zod";
import type { RestoreFallback } from "../backup";
import { msg, type Text } from "../messages";
import type { RepoJob } from "../repo-job";
import { DEFAULT_MODEL, MODEL_CHOICES, modelFor } from "../runs";
import { looksLikeCredential } from "../secret-values";
import { attempt, changed, errorOf, fromCode, tool, type AdminTool, type Kit } from "./kit";

/** DO の status() のうち、ここで読む項目 */
type SettingStatus = {
  key: { kind: string; savedAt: number } | null;
  github: { owner: string | null; kind: string; savedAt: number; isDefault: boolean }[];
  repo: { name: string; state: RepoJob["state"]; at: number; error: Text | null } | null;
  backup: { at: number; size: number } | null;
  restoreFallback: RestoreFallback | null;
};

export type SettingBackend = {
  status(): Promise<SettingStatus>;
  defaultModel(): Promise<string | null>;
  setDefaultModel(model: string | null): Promise<{ ok: true } | { ok: false; error: Text }>;
};

export function settingTools({ lang, ok, failed }: Kit, backend: SettingBackend): AdminTool[] {
  const models = (saved: string | null) => ({ saved, effective: modelFor(null, saved), fallback: DEFAULT_MODEL, choices: MODEL_CHOICES });

  /** 出せない文の代わりに、code があれば添える */
  const said = (e: Text | null) => {
    const shown = errorOf(e, lang);
    if (!shown) return null;
    return shown.code && !fromCode(e!) ? `${shown.message} (${shown.code})` : shown.message;
  };

  return [
    tool({
      name: "get_setup_state",
      title: "Read saved credentials, default model, repository opening and backup state",
      description:
        "Read what is set up on the action app: whether a Claude credential is saved (claude), which GitHub tokens are saved (github: owner, null for every owner, and which one is the default), the default model (saved is null when the owner has not chosen one) with the choices shown on the action page, the last repository opened from the action page, the newest backup, and whether an older backup had to be restored. Times are Unix ms. Values of keys and tokens are never returned. Never starts the container.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      run: async () => {
        const [s, saved] = await Promise.all([backend.status(), backend.defaultModel()]);
        return ok({
          claude: s.key && { kind: s.key.kind, savedAt: s.key.savedAt },
          github: s.github.map((t) => ({ owner: t.owner, kind: t.kind, savedAt: t.savedAt, isDefault: t.isDefault })),
          model: models(saved),
          repo: s.repo && { name: s.repo.name, state: s.repo.state, at: s.repo.at, error: said(s.repo.error) },
          backup: s.backup && { at: s.backup.at, size: s.backup.size },
          restoreFallback: s.restoreFallback && { at: s.restoreFallback.at, from: s.restoreFallback.from, skipped: s.restoreFallback.skipped, error: said(s.restoreFallback.error) },
        });
      },
    }),
    tool({
      name: "set_default_model",
      title: "Set the default model",
      description:
        "Choose the model that runs use when they do not name one, or pass null to go back to the built-in default. The choices are in get_setup_state; other model names are accepted too. New threads use it. A running container gets it at once, and a stopped one at its next start.",
      inputSchema: z.object({ model: z.string().nullable().describe("Claude model id, or null for the built-in default") }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      run: async (a) => {
        const model = a.model?.trim() || null;
        if (model !== null && looksLikeCredential(model)) return failed(msg("model_invalid"));
        const r = await attempt({ name: "defaultModel" }, () => backend.setDefaultModel(model));
        if (!r.ok) return failed(r.error);
        return changed({ name: "defaultModel" }, ok({ model: models(model) }));
      },
    }),
  ];
}
