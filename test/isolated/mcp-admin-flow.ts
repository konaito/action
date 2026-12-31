// MCP の管理の道具を、本物の台帳の Durable Object（偽のストレージ、コンテナ、GitHub）の上で呼ぶ
import { beforeEach, expect, test } from "bun:test";
import { api, everyStore, github, logs, put, reset, run, stored } from "./cluster";
import { mcpCaller, serveMcp, type McpBackend, type McpWho } from "../../lib/mcp";
import { KEEP_AUDIT } from "../../lib/mcp-audit";
import { GATEWAY_HEADER } from "../../lib/mcp-servers";

const HOST = "https://action.example.com";
const PLAIN = "https://api.example.com/v2";
const SECRET = "sk-ant-oat01-" + "MARKS".repeat(8);
const INPUT = "MARK-input-42";
const ADMIN = ["start_task_run", "list_repo_env", "set_repo_env", "delete_repo_env", "list_audit_log"];
const BASE = ["create_run", "list_runs", "get_run", "cancel_run", "list_sessions", "get_session", "get_status"];
const backend = api as unknown as McpBackend;

let yon = "";
beforeEach(async () => {
  await reset({ MAX_CONTAINERS: "3" });
  github.tasksFile = JSON.stringify({ tasks: { plain: { command: ["true"], timeoutMinutes: 5 } } });
  const made = await (api as unknown as { createApiToken(n: string, r: null, a: string[], t: boolean): Promise<{ value: string }> }).createApiToken("mcp", null, ["*"], true);
  yon = made.value;
});

type Who = { person: boolean; headers?: Record<string, string> };
const PERSON: Who = { person: true };
const token = (): Who => ({ person: false, headers: { authorization: `Bearer ${yon}` } });

const answers: string[] = [];
async function raw(o: Who, body: string) {
  const { caller } = await import("../../lib/runs-auth");
  const req = new Request(`${HOST}/api/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "user-agent": "claude-code/9.9 (me@example.com)", ...o.headers }, body });
  const who = await mcpCaller(req, o.person, HOST, caller);
  if (who instanceof Response) throw new Error(`refused: ${who.status}`);
  const res = await serveMcp(req, who as McpWho, backend);
  const text = await res.text();
  answers.push(text);
  return { status: res.status, text };
}
async function rpc(o: Who, method: string, params: object) {
  const { text } = await raw(o, JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }));
  return JSON.parse(/^data: (.+)$/m.exec(text)?.[1] ?? text) as any;
}
const call = (name: string, args: object, o: Who = PERSON) => rpc(o, "tools/call", { name, arguments: args });
const value = async (name: string, args: object) => {
  const r = (await call(name, args)).result;
  expect(r.isError ?? false, r.content[0].text).toBe(false);
  return r.structuredContent;
};
const refusal = async (name: string, args: object) => {
  const r = (await call(name, args)).result;
  expect(r.isError).toBe(true);
  return JSON.parse(r.content[0].text);
};
const tools = async (o: Who) => (await rpc(o, "tools/list", {})).result.tools as { name: string; description?: string; annotations?: Record<string, unknown> }[];
const saved = async () => (await value("list_repo_env", {})).repos.flatMap((e: any) => e.vars.map((v: any) => `${e.repo}:${v.name}`));
const trace = () => JSON.stringify({ answers, logs, stores: everyStore() });

test("本人の接続にだけ管理の道具が出る。API トークン、yon_ を併せた要求、中継を通った要求には出ず、呼んでも断る", async () => {
  expect((await tools(PERSON)).map((t) => t.name)).toEqual([...BASE, ...ADMIN]);
  const others: Who[] = [token(), { person: true, headers: { authorization: `Bearer ${yon}` } }, { person: true, headers: { [GATEWAY_HEADER]: "1" } }];
  expect((await api.setRepoEnv("octo/app", "REPORT_URL", PLAIN)).ok).toBe(true);
  for (const o of others) {
    expect((await tools(o)).map((t) => t.name)).toEqual(BASE);
    for (const [name, args] of [
      ["start_task_run", { repo: "octo/app", task: "plain" }],
      ["list_repo_env", {}],
      ["set_repo_env", { repo: "octo/app", name: "OTHER_URL", value: PLAIN }],
      ["delete_repo_env", { repo: "octo/app", name: "REPORT_URL" }],
      ["list_audit_log", {}],
    ] as const) {
      const r = await call(name, args, o);
      expect(r.error?.message ?? r.result?.content?.[0]?.text).toContain("not found");
      expect(r.result?.structuredContent).toBeUndefined();
    }
  }
  expect(await saved()).toEqual(["octo/app:REPORT_URL"]);
  expect(stored("runIds") ?? []).toEqual([]);
});

test("どの道具にも説明と、読むだけかと取り消せないかの注釈がある", async () => {
  for (const t of await tools(PERSON)) {
    expect(t.description!.length).toBeGreaterThan(10);
    expect([t.name, typeof t.annotations?.readOnlyHint, typeof t.annotations?.destructiveHint]).toEqual([t.name, "boolean", "boolean"]);
  }
});

test("秘密でない値は保存し、一覧は名前と時刻だけで、消せる", async () => {
  answers.length = 0;
  expect(await value("set_repo_env", { repo: "octo/app", name: "REPORT_URL", value: PLAIN })).toMatchObject({ saved: true, repo: "octo/app", name: "REPORT_URL" });
  expect((await value("list_repo_env", { repo: "OCTO/APP" })).repos).toEqual([{ repo: "octo/app", vars: [{ name: "REPORT_URL", savedAt: expect.any(Number) }], need: [] }]);
  expect(trace()).not.toContain(PLAIN);
  expect(await value("delete_repo_env", { repo: "octo/app", name: "REPORT_URL" })).toMatchObject({ deleted: true });
  expect(await value("delete_repo_env", { repo: "octo/app", name: "REPORT_URL" })).toMatchObject({ deleted: false });
  expect(await saved()).toEqual([]);
});

test("値を省くか、秘密と見える名前か値なら保存せず、値の無い URL を返す。値は応答にもログにも保存にも残らない", async () => {
  answers.length = 0;
  const url = `${HOST}/action?env-repo=octo%2Fapp&env-name=REPORT_URL`;
  expect(await value("set_repo_env", { repo: "octo/app", name: "REPORT_URL" })).toEqual({ saved: false, repo: "octo/app", name: "REPORT_URL", enterAt: url });
  for (const [name, v] of [
    ["REPORT_URL", SECRET],
    ["REPORT_URL", "https://MARKuser:MARKpw@localhost/x"],
    ["REPORT_URL", "MARKq7Rk2mZp9Xw4LsT8vNc1bYh6Jd3Fg5"],
    ["REPORT_TOKEN", "MARK"],
    ["DATABASE_URL", "MARK"],
  ]) {
    const r = await refusal("set_repo_env", { repo: "octo/app", name, value: v });
    expect([r.code, r.enterAt]).toEqual(["mcp_env_secret", url.replace("REPORT_URL", name)]);
  }
  // 名前の場所に値が来ても写さない。値の型が違っても写さない
  expect((await refusal("set_repo_env", { repo: "octo/app", name: "ghp_" + "MARKS".repeat(8) })).code).toBe("env_name_invalid");
  expect((await refusal("delete_repo_env", { repo: "octo/app", name: "ghp_" + "MARKS".repeat(8) })).code).toBe("env_name_invalid");
  await call("set_repo_env", { repo: "octo/app", name: "REPORT_URL", value: [SECRET] });
  expect((await refusal("set_repo_env", { repo: "octo/app", name: "PATH", value: "MARK" })).code).toBe("env_name_reserved");
  expect(await saved()).toEqual([]);
  expect(trace()).not.toContain("MARK");
  expect((await value("list_audit_log", {})).entries).toEqual([]);
});

test("読めない要求の本文に値が混ざっていても、ログにも応答にも出さない", async () => {
  answers.length = 0;
  await raw(PERSON, `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"set_repo_env","arguments":{"value":MARKbroken}}}`);
  await raw(PERSON, JSON.stringify({ jsonrpc: "2.0", id: "x", method: 5, params: { value: SECRET } }));
  expect(JSON.stringify({ answers, logs })).not.toContain("MARK");
});

test("start_task_run は POST /api/runs と同じ受け付けを通り、input を応答にも記録にも残さない", async () => {
  answers.length = 0;
  const r = await value("start_task_run", { repo: "octo/app", task: "plain", input: INPUT, source: "mcp" });
  expect(r.run).toMatchObject({ kind: "task", task: "plain", source: "mcp", state: expect.any(String) });
  expect(run(r.run.id)).toMatchObject({ tokenId: "oauth", task: "plain" });
  expect(stored<string>(`runIn:${r.run.id}`)).toBeString();
  expect(trace()).not.toContain("MARK");
  expect((await refusal("start_task_run", { repo: "octo/app", task: "plain", input: INPUT })).code).toBe("run_exists");
  expect((await refusal("start_task_run", { repo: "octo/app", task: "nope" })).code).toBe("task_not_found");
  expect((await refusal("start_task_run", { repo: "octo/app", task: "plain", input: "改行\nMARK" })).code).toBe("input_invalid");
  expect((await refusal("start_task_run", { repo: "octo/app", task: "plain", input: SECRET })).code).toBe("mcp_input_secret");
  expect((stored<string[]>("runIds") ?? []).length).toBe(1);
  expect(trace()).not.toContain("MARK");
  expect((await value("list_audit_log", {})).entries).toEqual([{ at: expect.any(Number), tool: "start_task_run", repo: "octo/app", task: "plain", run: r.run.id, via: "oauth", client: "claude-code/9.9" }]);
});

test("変えた道具だけを記録し、API トークンの run も残す。上限は KEEP_AUDIT 件", async () => {
  await value("set_repo_env", { repo: "octo/app", name: "REPORT_URL", value: PLAIN });
  await value("list_repo_env", {});
  const made = (await call("create_run", { repo: "octo/app", issue: 7 }, token())).result.structuredContent.run;
  await call("cancel_run", { id: made.id }, token());
  await value("delete_repo_env", { repo: "octo/app", name: "REPORT_URL" });
  const entries = (await value("list_audit_log", {})).entries;
  expect(entries.map((e: any) => [e.tool, e.via.startsWith("t_") ? "token" : e.via, e.name ?? e.run])).toEqual([
    ["delete_repo_env", "oauth", "REPORT_URL"],
    ["cancel_run", "token", made.id],
    ["create_run", "token", made.id],
    ["set_repo_env", "oauth", "REPORT_URL"],
  ]);
  put("mcpAudit", Array.from({ length: KEEP_AUDIT }, (_, i) => ({ at: i, tool: "set_repo_env", repo: "octo/app", via: "oauth", client: null })));
  await value("set_repo_env", { repo: "octo/app", name: "REPORT_URL", value: PLAIN });
  expect(stored<unknown[]>("mcpAudit")!.length).toBe(KEEP_AUDIT);
});
