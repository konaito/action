// GitHub と Claude の鍵の道具を、本物の台帳の Durable Object（偽のストレージ、コンテナ、GitHub）の上で呼ぶ
import { beforeEach, expect, test } from "bun:test";
import { api, boxOf, cutStarts, logs, put, reset, stored } from "./cluster";
import { ADMIN, answers, call, HOST, PERSON, refusal, tools, trace, value } from "./mcp-world";

const SECRET = "sk-ant-oat01-" + "MARKS".repeat(8);
const GH_SECRET = "ghp_" + "MARKS".repeat(8);
const HOLDER = "MARK-holder";
const NAMES = [
  "list_github_repos",
  "open_github_repo",
  "get_github_token_entry_link",
  "get_claude_key_entry_link",
  "set_default_github_token",
  "delete_github_token",
  "delete_claude_key",
];

const base = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(new Request(input, init).url);
  if (url.pathname === "/user/repos") return Response.json([{ full_name: "octo/app", private: true }]);
  if (url.pathname === "/orgs/Acme/repos") return Response.json({ message: "Bad credentials" }, { status: 401 });
  return base(input, init);
}) as typeof fetch;

type Token = { owner: string | null; savedAt: number };
let all: Token & Record<string, unknown>;

beforeEach(async () => {
  await reset({ MAX_CONTAINERS: "3" });
  answers.length = 0;
  const [first] = stored<(Token & Record<string, unknown>)[]>("githubTokens")!;
  all = { ...first, user: { id: 1, login: HOLDER, name: null } };
  put("githubTokens", [all, { ...all, owner: "Acme", kind: "fine-grained", savedAt: 2 }]);
});

const owners = () => stored<Token[]>("githubTokens")!.map((t) => t.owner);
const audit = async () => (await value("list_audit_log", {})).entries.map((e: any) => [e.tool, e.repo ?? e.name]);
const said = () => JSON.stringify({ answers, logs });

test("道具が出て、読むだけかと取り消せないかが実物に合う", async () => {
  expect(ADMIN).toEqual(expect.arrayContaining(NAMES));
  const listed = (await tools(PERSON)).filter((t) => NAMES.includes(t.name));
  expect(listed.filter((t) => t.annotations!.readOnlyHint).map((t) => t.name).sort()).toEqual(
    ["get_claude_key_entry_link", "get_github_token_entry_link", "list_github_repos"],
  );
  expect(listed.filter((t) => t.annotations!.destructiveHint).map((t) => t.name).sort()).toEqual(["delete_claude_key", "delete_github_token", "set_default_github_token"]);
});

test("repo の一覧は、読めなかったトークンの owner と理由を添え、持ち主の名前と値を返さない", async () => {
  const r = await value("list_github_repos", {});
  expect(r.repos).toEqual([{ name: "octo/app", private: true }]);
  expect(r.errors).toEqual([{ owner: "Acme", error: expect.any(String), code: "github_unauthorized" }]);
  expect(said()).not.toContain("MARK");
  expect(said()).not.toContain("ghp_");
  expect(await audit()).toEqual([]);
});

test("保存できたことは get_setup_state の savedAt で分かり、そこで読んだ owner で操作できる", async () => {
  expect((await value("get_setup_state", {})).claude).toBeNull();
  await api.setKey({ kind: "setup-token", value: SECRET });
  const state = await value("get_setup_state", {});
  expect(state.claude).toEqual({ kind: "setup-token", savedAt: expect.any(Number) });
  expect(state.github.map((t: any) => [t.owner, t.savedAt, t.isDefault])).toEqual([[null, 1, true], ["Acme", 2, false]]);
  expect(await value("set_default_github_token", { owner: state.github[1].owner })).toEqual({ changed: true, owner: "Acme" });
  expect(said()).not.toContain("MARK");
});

test("既定を替えた回だけを記録する。無い owner と読めない owner は断る", async () => {
  expect(await value("set_default_github_token", { owner: "*" })).toEqual({ changed: false, owner: "*" });
  expect((await refusal("set_default_github_token", { owner: "nobody" })).code).toBe("github_token_not_found");
  expect((await refusal("set_default_github_token", { owner: "no body" })).code).toBe("github_owner_invalid");
  expect(stored("githubDefault")).toBeUndefined();
  expect(await audit()).toEqual([]);
  expect(await value("set_default_github_token", { owner: "acme" })).toEqual({ changed: true, owner: "Acme" });
  expect(stored<{ owner: string }>("githubDefault")).toEqual({ owner: "Acme" });
  expect(await audit()).toEqual([["set_default_github_token", "Acme"]]);
});

test("トークンは名指しした1本だけを消す。読めない owner と省いた owner では、owner を決めないトークンを消さない", async () => {
  expect((await refusal("delete_github_token", { owner: "no body" })).code).toBe("github_owner_invalid");
  expect((await refusal("delete_github_token", { owner: "" })).code).toBe("github_owner_invalid");
  expect((await call("delete_github_token", {})).result?.isError).toBe(true);
  expect(await value("delete_github_token", { owner: "nobody" })).toEqual({ deleted: false, owner: "nobody" });
  expect(owners()).toEqual([null, "Acme"]);
  expect(await audit()).toEqual([]);
  expect(await value("delete_github_token", { owner: "ACME" })).toEqual({ deleted: true, owner: "Acme" });
  expect(owners()).toEqual([null]);
  expect(await value("delete_github_token", { owner: "*" })).toEqual({ deleted: true, owner: "*" });
  expect(owners()).toEqual([]);
  expect(await audit()).toEqual([["delete_github_token", "*"], ["delete_github_token", "Acme"]]);
});

test("Claude の鍵は、あるときだけ消して記録する。無いときはコンテナを止めない", async () => {
  expect((await api.start()).ok).toBe(true);
  expect(await value("delete_claude_key", {})).toEqual({ deleted: false });
  expect((await api.status()).phase).not.toBe("stopped");
  expect(await audit()).toEqual([]);
  await api.setKey({ kind: "setup-token", value: SECRET });
  expect(await value("delete_claude_key", {})).toEqual({ deleted: true });
  expect(stored("apiKey")).toBeUndefined();
  expect(await audit()).toEqual([["delete_claude_key", "claude-key"]]);
  expect(said()).not.toContain("MARK");
});

test("値を入れる欄の URL を返すだけで保存しない。値を引数に混ぜても、応答、記録、ログ、保存に残らない", async () => {
  const before = stored("githubTokens");
  expect(await value("get_github_token_entry_link", { token: GH_SECRET })).toEqual({ enterAt: `${HOST}/action?enter=github-token` });
  expect(await value("get_github_token_entry_link", { owner: "@acme", value: GH_SECRET })).toEqual({ enterAt: `${HOST}/action?enter=github-token&gh-owner=acme` });
  expect((await refusal("get_github_token_entry_link", { owner: GH_SECRET })).code).toBe("github_owner_invalid");
  expect(await value("get_claude_key_entry_link", { value: SECRET })).toEqual({ enterAt: `${HOST}/action?enter=claude-key` });
  expect(stored("githubTokens")).toEqual(before);
  expect(stored("apiKey")).toBeUndefined();
  expect(trace().replaceAll(HOLDER, "")).not.toContain("MARK");
  expect(await audit()).toEqual([]);
});

test("repo を開くと専用の台が起きて記録に残る。開いている途中の呼び直しは記録しない", async () => {
  expect((await refusal("open_github_repo", { repo: "octo/.." })).code).toBe("repo_invalid");
  expect((await refusal("open_github_repo", { repo: "octo/missing" })).code).toBe("github_not_found");
  expect(await audit()).toEqual([]);
  const openAt = `${HOST}/action`;
  expect(await value("open_github_repo", { repo: "octo/app" })).toEqual({ accepted: true, repo: "octo/app", openAt });
  expect((await value("get_setup_state", {})).repo).toEqual({ name: "octo/app", state: "queued", at: expect.any(Number), error: null });
  const unit = Object.keys(stored<Record<string, unknown>>("units") ?? {});
  expect(await value("open_github_repo", { repo: "OCTO/app" })).toEqual({ accepted: true, repo: "OCTO/app", openAt });
  expect(Object.keys(stored<Record<string, unknown>>("units") ?? {})).toEqual(unit);
  expect(boxOf("main").home.repos).toEqual([]);
  expect((await refusal("open_github_repo", { repo: "octo/other" })).code).toBe("repo_busy");
  expect(await audit()).toEqual([["open_github_repo", "octo/app"]]);
  expect(said()).not.toContain("MARK");
});

test("台を起こせず repo を開けなかった回も、開いた状態を変えたので変更の記録に残る", async () => {
  cutStarts(1);
  expect((await refusal("open_github_repo", { repo: "octo/app" })).code).toBeString();
  expect((await value("list_audit_log", {})).entries).toMatchObject([{ tool: "open_github_repo", repo: "octo/app", failed: true }]);
});
