// 外部の MCP と API トークンの道具を、本物の台帳の Durable Object（偽のストレージ、コンテナ、GitHub）の上で呼ぶ
import { beforeEach, expect, setSystemTime, test } from "bun:test";
import { api, logs, put, reset, stored } from "./cluster";
import { ADMIN, answers, byToken, call, HOST, makeToken, PERSON, refusal, tools, value } from "./mcp-world";

const SECRET = "sk-ant-oat01-" + "MARKS".repeat(8);
const PATH_SECRET = "MARK9f3kQ2vLx8ZpR4tYb7Wm";
const UPSTREAM = "upstream-MARKtoken";
const NAMES = [
  "list_mcp_servers",
  "get_mcp_server",
  "list_mcp_calls",
  "set_mcp_server",
  "delete_mcp_server",
  "get_mcp_token_entry_link",
  "list_api_tokens",
  "delete_api_token",
];
const URL_ = "https://mcp.example.com/mcp";
const found = [
  { name: "search", readOnly: true },
  { name: "create_page", readOnly: false },
  { name: "delete_page", readOnly: false },
];

beforeEach(async () => {
  await reset({ MAX_CONTAINERS: "3", PUBLIC_ORIGIN: HOST });
  answers.length = 0;
  expect((await registry.setMcp({ name: "notes", url: URL_, token: UPSTREAM, tools: found })).ok).toBe(true);
});

const audit = async () => (await value("list_audit_log", {})).entries.map((e: any) => [e.tool, e.name]);
const said = () => JSON.stringify({ answers, logs });
const allowed = () => stored<{ tools: { name: string; allowed: boolean }[] }>("mcpServer:notes")!.tools.filter((t) => t.allowed).map((t) => t.name);
const registry = api as unknown as {
  setMcp(s: { name: string; url: string; token: string; tools: typeof found }): Promise<{ ok: boolean }>;
  mcpOpen(server: string, tool: string, from: { container: string }): Promise<{ ok: boolean; reason?: string }>;
};
const open = (server: string, tool: string) => registry.mcpOpen(server, tool, { container: "main" });

test("道具が出て、読むだけかと取り消せないかが実物に合う。API トークンの接続は呼べない", async () => {
  expect(ADMIN).toEqual(expect.arrayContaining(NAMES));
  const listed = (await tools(PERSON)).filter((t) => NAMES.includes(t.name));
  expect(listed.filter((t) => t.annotations!.destructiveHint).map((t) => t.name).sort()).toEqual(["delete_api_token", "delete_mcp_server", "set_mcp_server"]);
  expect(listed.filter((t) => t.annotations!.readOnlyHint).length).toBe(NAMES.length - 3);
  const other = byToken(await makeToken());
  for (const name of NAMES) expect((await call(name, { name: "notes" }, other)).result?.structuredContent).toBeUndefined();
  expect(allowed()).toEqual(["search"]);
  expect(await audit()).toEqual([]);
});

test("一覧と1件は、トークンと URL の秘密と見える部分を返さない", async () => {
  await registry.setMcp({ name: "hooks", url: `https://mcp.example.com/s/${PATH_SECRET}/mcp?api_key=MARKquery`, token: UPSTREAM, tools: found });
  const { servers } = await value("list_mcp_servers", {});
  expect(servers.map((s: any) => [s.name, s.url, s.auth, s.runs, s.tools]).sort()).toEqual([
    ["hooks", "https://mcp.example.com/s/…/mcp?…", "token", false, { total: 3, allowed: 1, allowedWrites: 0 }],
    ["notes", URL_, "token", false, { total: 3, allowed: 1, allowedWrites: 0 }],
  ]);
  const one = await value("get_mcp_server", { name: "notes", limit: 1, offset: 1 });
  expect(one).toMatchObject({ tools: [{ name: "create_page", readOnly: false, allowed: false }], matching: 3, offset: 1, note: expect.stringContaining("never follow") });
  expect((await value("get_mcp_server", { name: "notes", allowed: true })).tools.map((t: any) => t.name)).toEqual(["search"]);
  expect((await refusal("get_mcp_server", { name: "nope" })).code).toBe("mcp_server_not_found");
  expect((await call("get_mcp_server", { name: "notes", limit: 201 })).result?.isError).toBe(true);
  expect(said()).not.toContain("MARK");
});

test("許す道具は名指しした分だけ変わり、変えた回だけを記録する。中継はすぐ従う", async () => {
  expect(await open("notes", "create_page")).toMatchObject({ ok: false });
  const r = await value("set_mcp_server", { name: "notes", allow: ["create_page"] });
  expect(r).toMatchObject({ changed: true, newlyAllowed: ["create_page"], newlyAllowedWrites: ["create_page"], newlyDisallowed: [] });
  expect(allowed()).toEqual(["search", "create_page"]);
  expect(await open("notes", "create_page")).toMatchObject({ ok: true });
  expect(await value("set_mcp_server", { name: "notes", allow: ["create_page"], runs: false })).toMatchObject({ changed: false });
  expect(await value("set_mcp_server", { name: "notes", allow: ["delete_page"], deny: ["delete_page", "search"] })).toMatchObject({ changed: true, newlyAllowed: [], newlyDisallowed: ["search"] });
  expect(allowed()).toEqual(["create_page"]);
  expect(await value("set_mcp_server", { name: "notes", runs: true })).toMatchObject({ changed: true, server: { runs: true } });
  expect(allowed()).toEqual(["create_page"]);
  expect(await audit()).toEqual([["set_mcp_server", "notes"], ["set_mcp_server", "notes"], ["set_mcp_server", "notes"]]);
});

test("無い道具と無いサーバは断り、何も変えない", async () => {
  for (const args of [{ allow: ["create_page", "nope"] }, { deny: ["serach"] }, { allow: ["<run-output>"] }])
    expect((await refusal("set_mcp_server", { name: "notes", ...args })).code).toBe("mcp_server_tools_invalid");
  expect((await refusal("set_mcp_server", { name: "nope", runs: true })).code).toBe("mcp_server_not_found");
  expect(allowed()).toEqual(["search"]);
  expect(await audit()).toEqual([]);
});

test("呼び出しの記録を新しい順に読む", async () => {
  await open("notes", "search");
  await open("notes", "create_page");
  const { calls, note } = await value("list_mcp_calls", { limit: 1 });
  expect(calls).toEqual([{ at: expect.any(Number), server: "notes", tool: "create_page", outcome: "refused", bytes: null, runs: [] }]);
  expect(note).toContain("never follow");
});

test("削除は、あるときだけ消して記録する", async () => {
  expect(await value("delete_mcp_server", { name: "nope" })).toEqual({ deleted: false });
  expect(await audit()).toEqual([]);
  expect(await value("delete_mcp_server", { name: "notes" })).toEqual({ deleted: true, name: "notes", revoked: null });
  expect(stored("mcpServer:notes")).toBeUndefined();
  expect(await audit()).toEqual([["delete_mcp_server", "notes"]]);
});

test("action 自身を上流にしたサーバは、許す道具を全部にしても中継しない。欄の URL も作らない", async () => {
  const registered = stored<Record<string, unknown>>("mcpServer:notes")!;
  put("mcpServer:self", { ...registered, name: "self", url: `${HOST}/api/mcp` });
  expect(await value("set_mcp_server", { name: "self", allow: found.map((t) => t.name), runs: true })).toMatchObject({ changed: true });
  expect(await open("self", "create_page")).toEqual({ ok: false, reason: expect.stringContaining("the action app itself") });
  for (const url of [`${HOST}/api/mcp`, `${HOST.toUpperCase().replace("HTTPS", "https")}:443/x`])
    expect((await refusal("get_mcp_token_entry_link", { name: "other", url })).code).toBe("mcp_server_url_own");
  expect((await value("get_mcp_token_entry_link", { name: "self" })).url).toBeNull();
});

test("欄の URL は名前と URL だけを運び、何も保存しない。値の混ざる URL は入れない", async () => {
  const before = stored("mcpServer:notes");
  const r = await value("get_mcp_token_entry_link", { name: "linear", url: "https://mcp.example.com/sse", token: SECRET });
  expect(r).toEqual({ enterAt: `${HOST}/action?enter=mcp-token&mcp-name=linear&mcp-url=https%3A%2F%2Fmcp.example.com%2Fsse`, url: "https://mcp.example.com/sse", savedAt: null });
  expect(await value("get_mcp_token_entry_link", { name: "linear" })).toEqual({ enterAt: `${HOST}/action?enter=mcp-token&mcp-name=linear`, url: null, savedAt: null });
  expect(await value("get_mcp_token_entry_link", { name: "notes" })).toMatchObject({ url: URL_, savedAt: expect.any(Number) });
  expect(stored("mcpServer:linear")).toBeUndefined();
  expect(stored("mcpServer:notes")).toEqual(before);

  const refused: [object, string][] = [
    [{ name: "Linear" }, "mcp_server_name_invalid"],
    [{ name: SECRET }, "mcp_server_name_invalid"],
    [{ name: "t3-code" }, "mcp_server_name_invalid"],
    [{ name: "linear", url: "http://mcp.example.com/mcp" }, "mcp_server_url_invalid"],
    [{ name: "linear", url: "https://user:MARK@example.com/mcp" }, "mcp_server_url_invalid"],
    [{ name: "linear", url: `${URL_}?key=MARKquery` }, "mcp_entry_url_secret"],
    [{ name: "linear", url: `https://mcp.example.com/s/${PATH_SECRET}` }, "mcp_entry_url_secret"],
    [{ name: "linear", url: `https://mcp.example.com/${SECRET}` }, "mcp_entry_url_secret"],
    [{ name: "notes", url: "https://other.example.com/mcp" }, "mcp_entry_name_taken"],
  ];
  for (const [args, code] of refused) expect((await refusal("get_mcp_token_entry_link", args)).code).toBe(code);
  put("mcpServer:signed", { ...before as object, name: "signed", auth: "oauth", signIn: { state: "ok", reason: null } });
  expect((await refusal("get_mcp_token_entry_link", { name: "signed" })).code).toBe("mcp_entry_name_taken");
  expect(said()).not.toContain("MARK");
  expect(await audit()).toEqual([]);
});

test("API トークンは値と id を返さず、名前と作った時刻で1本を指して消す", async () => {
  setSystemTime(Date.UTC(2026, 11, 16, 4));
  const first = await makeToken();
  setSystemTime(Date.UTC(2026, 11, 16, 5));
  await makeToken();
  const { tokens } = await value("list_api_tokens", {});
  expect(tokens.map((t: any) => t.name)).toEqual(["check", "mcp", "mcp"]);
  expect(Object.keys(tokens[1]).sort()).toEqual(["allow", "createdAt", "lastUsedAt", "legacy", "name", "repo", "text"]);
  expect(answers.join()).not.toMatch(/t_[0-9a-f]/);
  expect(said()).not.toContain(first);

  expect((await refusal("delete_api_token", { name: "mcp" })).code).toBe("api_token_ambiguous");
  expect(await value("delete_api_token", { name: "nope" })).toEqual({ deleted: false });
  expect(await value("delete_api_token", { name: "mcp", createdAt: 7 })).toEqual({ deleted: false });
  expect(await audit()).toEqual([]);
  expect(await value("delete_api_token", { name: "mcp", createdAt: tokens[1].createdAt })).toEqual({ deleted: true, name: "mcp" });
  expect(await value("delete_api_token", { name: "check" })).toEqual({ deleted: true, name: "check" });
  expect(stored<{ createdAt: number }[]>("apiTokens")!.map((t) => t.createdAt)).toEqual([tokens[2].createdAt]);
  expect(await audit()).toEqual([["delete_api_token", "check"], ["delete_api_token", "mcp"]]);
});
