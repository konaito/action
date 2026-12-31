// 管理の道具に共通の守り（docs/06-mcp.md の「応答の伏せ字」と「変更の記録」）を、偽の台帳の上で /api/mcp から確かめる
import { expect, test } from "bun:test";
import { serveMcp, type McpBackend } from "../lib/mcp";
import { adminTools, type AdminBackend } from "../lib/mcp-tools";
import type { Kit } from "../lib/mcp-tools/kit";

const ORIGIN = "https://action.example.com";
const KEY = `ghp_${"a".repeat(36)}`;
const HOOK = `${ORIGIN}/api/hooks/thread-1/${"Z".repeat(24)}`;
const HIDDEN = ["a".repeat(36), "Z".repeat(24)];
const DIRTY = `${KEY} ${HOOK}`;

const server = (allowed: boolean) => ({ name: "notion", url: "https://mcp.example.com/mcp", auth: "token", savedAt: 1, runs: false, tools: [{ name: `get_${KEY}`, readOnly: false, allowed: false }, { name: "search", readOnly: true, allowed }] });
const linkRow = {
  id: "l_0000000000", state: "ready", repo: "octo/app", reason: DIRTY, source: { threadId: "t-src", path: "/threads/e/t-src" }, target: { threadId: "t-dst", path: "/threads/e/t-dst" },
  createdAt: 1, readyAt: 2, error: null, step: "done", branch: "b", base: "main", opens: 0, launches: 0, upTo: null,
};
const LIMITS = { values: { idleMinutes: 15 }, file: { idleMinutes: 15 }, saved: [] };

/** 読む口は値を返し、変える口は失敗の中身を持って投げる */
function world(over: Record<string, unknown> = {}) {
  const audit: any[] = [];
  const boom = async () => {
    throw new Error(`exit 1: /home/node/work ${DIRTY}`);
  };
  const reads: Record<string, unknown> = {
    listMcp: async () => ({ servers: [server(true)], calls: [{ id: "c", at: 1, server: "notion", tool: `get_${KEY}`, runs: [], outcome: "ok", bytes: 1 }] }),
    linkList: async () => [linkRow],
    link: async () => linkRow,
    peekLink: async () => ({ link: linkRow, role: "target", previous: [], after: { turns: 1, branch: `fix/${KEY}`, pr: { number: 1, url: HOOK }, changes: false } }),
    repoEnvs: async () => [{ repo: "octo/app", vars: [{ name: "REPORT_URL", savedAt: 1 }], need: [{ name: "X", at: 1 }] }],
    status: async () => ({ key: { kind: "api-key", savedAt: 1 }, github: [{ owner: "octo", isDefault: false, kind: "classic", savedAt: 1 }], repo: null, backup: null, restoreFallback: null, runs: { queued: 0 } }),
    settings: async () => LIMITS,
    apiTokens: async () => [{ id: "t_1", name: "ci", repo: null, allow: ["*"], text: false, legacy: false, createdAt: 1, lastUsedAt: null }],
    defaultModel: async () => null,
    recordAudit: async (e: unknown) => void audit.push(e),
    auditLog: async () => [],
  };
  const backend = new Proxy({ ...reads, ...over }, { get: (t, k) => (k in t ? (t as any)[k] : k === "then" ? undefined : boom) }) as unknown as McpBackend;
  return { backend, audit };
}

async function call(backend: McpBackend, name: string, args: object) {
  const req = new Request(`${ORIGIN}/api/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
  const text = await (await serveMcp(req, { id: "oauth", repo: null, admin: true }, backend)).text();
  return { text, result: JSON.parse(/^data: (.+)$/m.exec(text)?.[1] ?? text).result };
}

const clean = (text: string) => HIDDEN.filter((s) => text.includes(s));

test("外から来る文字列は、どの道具の答えでも伏せ字を通る", async () => {
  const { backend } = world();
  const reads: [string, object][] = [
    ["list_mcp_calls", {}],
    ["get_mcp_server", { name: "notion" }],
    ["list_conversation_links", {}],
    ["get_conversation_link", { id: linkRow.id }],
    ["get_conversation_link", { threadId: "t-dst" }],
  ];
  for (const [name, args] of reads) {
    const r = await call(backend, name, args);
    expect([name, r.result.isError ?? false, clean(r.text)]).toEqual([name, false, []]);
  }
});

/** 変える道具と、呼ぶ引数と、記録に残るはずの物 */
const CHANGING: Record<string, [object, object]> = {
  start_task_run: [{ repo: "octo/app", task: "report" }, { repo: "octo/app", task: "report" }],
  set_repo_env: [{ repo: "octo/app", name: "REPORT_URL", value: "https://example.com" }, { repo: "octo/app", name: "REPORT_URL" }],
  delete_repo_env: [{ repo: "octo/app", name: "REPORT_URL" }, { repo: "octo/app", name: "REPORT_URL" }],
  start_container: [{}, { name: "main" }],
  stop_containers: [{}, { name: "all" }],
  set_container_settings: [{ limits: { idleMinutes: 10 } }, { name: "limits" }],
  reset_container_settings: [{}, { name: "limits" }],
  set_default_model: [{ model: "claude-haiku-5-5" }, { name: "defaultModel" }],
  open_github_repo: [{ repo: "octo/app" }, { repo: "octo/app" }],
  set_default_github_token: [{ owner: "octo" }, { name: "octo" }],
  delete_github_token: [{ owner: "octo" }, { name: "octo" }],
  delete_claude_key: [{}, { name: "claude-key" }],
  set_mcp_server: [{ name: "notion", deny: ["search"] }, { name: "notion" }],
  delete_mcp_server: [{ name: "notion" }, { name: "notion" }],
  delete_api_token: [{ name: "ci" }, { name: "ci" }],
  open_session: [{ threadId: "t-src" }, { name: "t-src" }],
  revert_conversation_link: [{ id: linkRow.id }, { repo: "octo/app", name: linkRow.id }],
};

test("変える道具は全部、ここに並ぶ", () => {
  const writing = adminTools({} as Kit, {} as AdminBackend).filter((t) => !t.annotations.readOnlyHint).map((t) => t.name);
  expect(Object.keys(CHANGING).sort()).toEqual(writing.sort());
});

test("呼んだ先が途中で投げても変更の記録に残り、投げた文は答えにもログにも出ない", async () => {
  const warn = console.warn;
  const logs: string[] = [];
  console.warn = (...a: unknown[]) => void logs.push(a.join(" "));
  try {
    for (const [name, [args, change]] of Object.entries(CHANGING)) {
      const { backend, audit } = world();
      const r = await call(backend, name, args);
      expect([name, r.result.isError, JSON.parse(r.result.content[0].text).code]).toEqual([name, true, "mcp_tool_failed"]);
      expect([name, audit]).toEqual([name, [{ tool: name, ...change, failed: true, via: "oauth", client: null }]]);
      expect([name, clean(r.text), r.text.includes("/home/node")]).toEqual([name, [], false]);
    }
    expect([clean(logs.join("\n")), logs.join("\n").includes("/home/node")]).toEqual([[], false]);
  } finally {
    console.warn = warn;
  }
});

test("つなぎを戻した後の読み直しが投げても、記録に残る", async () => {
  let reads = 0;
  const { backend, audit } = world({
    link: async () => {
      if (reads++) throw new Error("storage");
      return linkRow;
    },
    revertLink: async () => ({ ok: true, path: "/threads/e/t-src" }),
  });
  expect((await call(backend, "revert_conversation_link", { id: linkRow.id })).result.isError).toBe(true);
  expect(audit).toMatchObject([{ tool: "revert_conversation_link", name: linkRow.id, failed: true }]);
});

test("開いた repo と退避のエラーの文は、コンテナの出力を含むときは返さない", async () => {
  const inside = { code: "about_repo", args: { repo: "octo/app", reason: "fatal: /home/node/work/octo/app" } };
  const { backend } = world({
    status: async () => ({ key: null, github: [], repo: { name: "octo/app", state: "failed", at: 1, error: inside }, backup: null, restoreFallback: { at: 1, from: 1, skipped: 1, error: "tar: /home/node/.t3: broken" } }),
  });
  const r = await call(backend, "get_setup_state", {});
  expect([r.result.isError ?? false, r.text.includes("/home/node")]).toEqual([false, false]);
});

test("読み取りが投げた文も、答えに出さない", async () => {
  const { backend, audit } = world({
    linkList: async () => {
      throw new Error(`/home/node ${DIRTY}`);
    },
  });
  const r = await call(backend, "list_conversation_links", {});
  expect([JSON.parse(r.result.content[0].text).code, r.text.includes("/home/node"), clean(r.text), audit]).toEqual(["mcp_read_failed", false, [], []]);
});

test("gh と _ を含むふつうの名前は置き換えず、読んだ名前をそのまま引数に戻せる", async () => {
  const names = ["highlight_text", "flight_tracker", "weighs_app"];
  const { backend } = world({ listMcp: async () => ({ servers: [{ ...server(true), tools: names.map((name) => ({ name, readOnly: true, allowed: false })) }], calls: [] }) });
  const r = await call(backend, "get_mcp_server", { name: "notion" });
  expect(r.result.structuredContent.tools.map((t: { name: string }) => t.name)).toEqual(names);
  const link = await call(backend, "set_repo_env", { repo: "octo/flight_tracker", name: "REPORT_URL" });
  expect(link.result.structuredContent.enterAt).toContain("flight_tracker");
});

test("名前に続けて書いた本物の長さのトークンは伏せる", async () => {
  const { backend } = world({ linkList: async () => [{ ...linkRow, reason: `x${KEY} token_ghs_abc (${KEY})` }] });
  const r = await call(backend, "list_conversation_links", {});
  expect(r.result.structuredContent.links[0].reason).toBe("xghp_… token_ghs_… (ghp_…)");
});

test("名前の項目でも、英字の直後の token は伏せる。小文字だけの短い続きは名前とみなす", async () => {
  const jwt = `ghs_1234567_${["eyJ" + "h".repeat(20), "eyJ" + "p".repeat(40), "S".repeat(43)].join(".")}`;
  const hidden = [`\x1b[32m${jwt}`, `x${jwt}`, "mghp_Ab12", `mghp_${"a".repeat(36)}`, "weighs_app.mghp_Ab12"];
  const kept = ["weighs_app", "octo_flight_tracker", "highlight_text-v"];
  const { backend } = world({ listMcp: async () => ({ servers: [{ ...server(true), tools: [...hidden, ...kept].map((name) => ({ name, readOnly: true, allowed: false })) }], calls: [] }) });
  const r = await call(backend, "get_mcp_server", { name: "notion" });
  const shown = r.result.structuredContent.tools.map((t: { name: string }) => t.name);
  expect(shown.slice(hidden.length)).toEqual(kept);
  expect(shown.slice(0, hidden.length).filter((s: string) => /1234567|eyJ|Ab12|a{36}/.test(s))).toEqual([]);
});

test("repo の一覧の名前と URL の項目は、flight_tracker を置き換えない。URL の webhook のトークンは伏せる", async () => {
  const url = "https://github.com/octo/flight_tracker/pull/1";
  const { backend } = world({
    repos: async () => ({ repos: [{ name: "octo/flight_tracker", private: true }], errors: [] }),
    listMcp: async () => ({ servers: [{ ...server(true), url: "https://mcp.example.com/flight_tracker/mcp" }], calls: [] }),
    peekLink: async () => ({ link: linkRow, role: "target", previous: [], after: { turns: 1, branch: "fix/weighs_app", pr: { number: 1, url }, changes: false } }),
  });
  expect((await call(backend, "list_github_repos", {})).result.structuredContent.repos[0].name).toBe("octo/flight_tracker");
  expect((await call(backend, "get_mcp_server", { name: "notion" })).result.structuredContent.server.url).toBe("https://mcp.example.com/flight_tracker/mcp");
  const link = await call(backend, "get_conversation_link", { threadId: "t-dst" });
  expect(link.result.structuredContent.after).toMatchObject({ branch: "fix/weighs_app", pr: { url } });
  expect(clean((await call(backend, "get_conversation_link", { threadId: "t-dst" })).text)).toEqual([]);
});

test("自由な文の項目は、名前の形でも伏せる", async () => {
  const { backend } = world({ linkList: async () => [{ ...linkRow, repo: "octo/flight_tracker", reason: "mghp_abc" }] });
  const r = await call(backend, "list_conversation_links", {});
  expect(r.result.structuredContent.links[0]).toMatchObject({ repo: "octo/flight_tracker", reason: "mghp_…" });
});

test("open_session が失敗を返した回は、先に変えた物があるときだけ記録する", async () => {
  for (const [changed, recorded] of [[true, 1], [undefined, 0]] as const) {
    const { backend, audit } = world({ openSession: async () => ({ ok: false, error: "no", ...(changed ? { changed } : {}) }) });
    expect((await call(backend, "open_session", { threadId: "t-src" })).result.isError).toBe(true);
    expect(audit).toHaveLength(recorded);
  }
});
