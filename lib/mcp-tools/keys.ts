// GitHub と Claude の鍵の道具（docs/06-mcp.md の同じ名前の節）。画面の API（routes/action/api/github/、claude.ts）と同じ台帳の関数と検査を通す。
// 鍵とトークンの値は受けず、返さない。保存は、持ち主が値を入れる欄を開く URL を返す
import { z } from "zod";
import type { ClaudeKind } from "../claude-auth";
import { parseOwner, parseRepo, type GitHubKind, type Repo } from "../github";
import { errorBody, msg, render, type Text } from "../messages";
import { changed, repoArg, tool, type AdminTool, type Kit } from "./kit";

type Result = { ok: true } | { ok: false; error: Text };
type SavedToken = { owner: string | null; kind: GitHubKind; savedAt: number; isDefault: boolean };

export type KeyBackend = {
  repos(): Promise<{ repos: Repo[]; errors: { owner: string | null; error: Text }[] }>;
  openRepo(name: string): Promise<Result>;
  status(): Promise<{ key: { kind: ClaudeKind; savedAt: number } | null; github: SavedToken[]; repo: { name: string; state: string; at: number; error: Text | null } | null }>;
  setGitHubDefault(owner: string | null): Promise<Result>;
  deleteGitHubToken(owner: string | null): Promise<void>;
  deleteKey(): Promise<void>;
};

/** 画面の秘密の欄を開く URL（lib/page.ts の showEntry）。enter は欄の名前、fields は秘密でない欄の id と値 */
export const entryUrl = (origin: string, enter: string, fields: Record<string, string> = {}) => `${origin}/action?${new URLSearchParams({ enter, ...fields })}`;

const ALL = "*";
const ownerLabel = (owner: string | null) => owner ?? ALL;
const ownerArg = z.string().describe("GitHub user or organization the token is saved for, as listed by get_saved_keys, or * for the token used for every owner");
/** * は owner を決めないトークン（null）。読めない owner は undefined にして、null と取り違えない */
const readOwner = (input: string): string | null | undefined => (input.trim() === ALL ? null : (parseOwner(input) ?? undefined));

const reading = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const destructive = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };
const NEVER_ASK = "Never ask the user to paste it into the chat: give them the returned enterAt link, then check with get_saved_keys that savedAt is new.";

export function keyTools({ origin, lang, ok, failed }: Kit, backend: KeyBackend): AdminTool[] {
  const saved = async (owner: string | null) => (await backend.status()).github.find((t) => t.owner?.toLowerCase() === owner?.toLowerCase());

  return [
    tool({
      name: "list_github_repos",
      title: "List GitHub repositories",
      description: "List the repositories that the GitHub tokens saved on the action app can read, up to 300 for each token. errors lists tokens whose repositories could not be read. Asks GitHub each time.",
      inputSchema: z.object({}),
      annotations: { ...reading, openWorldHint: true },
      run: async () => {
        const { repos, errors } = await backend.repos();
        return ok({ repos, errors: errors.map((e) => ({ owner: ownerLabel(e.owner), ...errorBody(e.error, lang) })) });
      },
    }),
    tool({
      name: "open_github_repo",
      title: "Open a GitHub repository in the action app",
      description:
        "Open a repository in its own container, as the open button on the action page does. Starts a container, which costs money and counts against the monthly limit. Returns at once: follow it with get_repo_opening. To start a conversation there, the user opens openAt and opens the same repository, which reuses the ready container.",
      inputSchema: z.object({ repo: repoArg }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      run: async (a) => {
        const repo = parseRepo(a.repo);
        if (!repo) return failed(msg("repo_invalid"));
        const openAt = `${origin}/action`;
        const now = (await backend.status()).repo;
        const underway = now && (now.state === "queued" || now.state === "opening") && now.name.toLowerCase() === repo.toLowerCase();
        if (underway) return ok({ accepted: true, repo, openAt });
        const r = await backend.openRepo(repo);
        if (!r.ok) return failed(r.error);
        return changed({ repo }, ok({ accepted: true, repo, openAt }));
      },
    }),
    tool({
      name: "get_repo_opening",
      title: "Get the state of the repository being opened",
      description: "Read the last repository opened with open_github_repo or the action page: its name, state (queued, opening, ready or failed), when the state changed (Unix ms) and the error. opening is null when there is none.",
      inputSchema: z.object({}),
      annotations: reading,
      run: async () => {
        const r = (await backend.status()).repo;
        return ok({ opening: r && { repo: r.name, state: r.state, at: r.at, error: r.error && render(r.error, lang) } });
      },
    }),
    tool({
      name: "get_saved_keys",
      title: "List saved GitHub tokens and the Claude key",
      description:
        "Read which keys are saved on the action app: for the Claude key its kind and when it was saved, and for each GitHub token the owner it is for (* for every owner), its kind, whether it is the default and when it was saved (Unix ms). No value and no account name of the token holder is returned.",
      inputSchema: z.object({}),
      annotations: reading,
      run: async () => {
        const s = await backend.status();
        return ok({
          claude: s.key && { kind: s.key.kind, savedAt: s.key.savedAt },
          github: s.github.map((t) => ({ owner: ownerLabel(t.owner), kind: t.kind, isDefault: t.isDefault, savedAt: t.savedAt })),
        });
      },
    }),
    tool({
      name: "get_github_token_entry_link",
      title: "Get the link to save a GitHub token",
      description: `Get a link that opens the GitHub token field on the action page, where the user saves a token. A token saved for the same owner is replaced. A fine-grained token saved with no owner is kept under its holder's own account. ${NEVER_ASK}`,
      inputSchema: z.object({ owner: z.string().optional().describe("GitHub user or organization the token is for. Leave out for a classic token used for every owner") }),
      annotations: reading,
      run: async (a) => {
        const owner = a.owner?.trim() ? readOwner(a.owner) : null;
        if (owner === undefined) return failed(msg("github_owner_invalid"));
        return ok({ enterAt: entryUrl(origin, "github-token", owner ? { "gh-owner": owner } : {}) });
      },
    }),
    tool({
      name: "get_claude_key_entry_link",
      title: "Get the link to save the Claude key",
      description: `Get a link that opens the Claude key field on the action page, where the user saves an API key or setup token. It replaces the saved one and stops the running container. ${NEVER_ASK}`,
      inputSchema: z.object({}),
      annotations: reading,
      run: async () => ok({ enterAt: entryUrl(origin, "claude-key") }),
    }),
    tool({
      name: "set_default_github_token",
      title: "Choose the default GitHub token",
      description:
        "Choose which saved GitHub token is used when no repository is known, such as by the pull request button in T3 Code. Running containers receive the change; one that cannot be updated is stopped.",
      inputSchema: z.object({ owner: ownerArg }),
      annotations: destructive,
      run: async (a) => {
        const owner = readOwner(a.owner);
        if (owner === undefined) return failed(msg("github_owner_invalid"));
        const found = await saved(owner);
        if (!found) return failed(msg("github_token_not_found"));
        const name = ownerLabel(found.owner);
        if (found.isDefault) return ok({ changed: false, owner: name });
        const r = await backend.setGitHubDefault(found.owner);
        if (!r.ok) return failed(r.error);
        return changed({ name }, ok({ changed: true, owner: name }));
      },
    }),
    tool({
      name: "delete_github_token",
      title: "Delete a saved GitHub token",
      description:
        "Delete the GitHub token saved for an owner. It cannot be recovered: the user has to enter a token again. Repositories that only it could read can no longer be opened or run. A running container that cannot be updated is stopped.",
      inputSchema: z.object({ owner: ownerArg }),
      annotations: destructive,
      run: async (a) => {
        const owner = readOwner(a.owner);
        if (owner === undefined) return failed(msg("github_owner_invalid"));
        const found = await saved(owner);
        if (!found) return ok({ deleted: false, owner: ownerLabel(owner) });
        await backend.deleteGitHubToken(found.owner);
        const name = ownerLabel(found.owner);
        return changed({ name }, ok({ deleted: true, owner: name }));
      },
    }),
    tool({
      name: "delete_claude_key",
      title: "Delete the saved Claude key",
      description: "Delete the saved Claude API key or setup token and stop the running container. It cannot be recovered: the user has to enter it again. Claude Code cannot work until then.",
      inputSchema: z.object({}),
      annotations: destructive,
      run: async () => {
        if (!(await backend.status()).key) return ok({ deleted: false });
        await backend.deleteKey();
        return changed({ name: "claude-key" }, ok({ deleted: true }));
      },
    }),
  ];
}
