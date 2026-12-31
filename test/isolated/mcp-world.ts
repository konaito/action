// MCP の道具の群の試験が共有する道具立て。本物の台帳の Durable Object（cluster.ts）の上で /api/mcp を呼ぶ
import { expect } from "bun:test";
import { api, everyStore, logs } from "./cluster";
import { mcpCaller, serveMcp, type McpBackend, type McpWho } from "../../lib/mcp";
import { adminTools, type AdminBackend } from "../../lib/mcp-tools";
import type { Kit } from "../../lib/mcp-tools/kit";

export const HOST = "https://action.example.com";
export const BASE = ["create_run", "list_runs", "get_run", "cancel_run", "list_sessions", "get_session", "get_status"];
/** 本人の接続にだけ出る道具の名前。登録簿から読むので、群が道具を足しても直さない */
export const ADMIN = adminTools({} as Kit, {} as AdminBackend).map((t) => t.name);
const backend = api as unknown as McpBackend;

export type Who = { person: boolean; headers?: Record<string, string> };
export const PERSON: Who = { person: true };

export async function makeToken(): Promise<string> {
  const made = await (api as unknown as { createApiToken(n: string, r: null, a: string[], t: boolean): Promise<{ value: string }> }).createApiToken("mcp", null, ["*"], true);
  return made.value;
}
export const byToken = (yon: string): Who => ({ person: false, headers: { authorization: `Bearer ${yon}` } });

export const answers: string[] = [];
export async function raw(o: Who, body: string) {
  const { caller } = await import("../../lib/runs-auth");
  const req = new Request(`${HOST}/api/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "user-agent": "claude-code/9.9 (me@example.com)", ...o.headers }, body });
  const who = await mcpCaller(req, o.person, HOST, caller);
  if (who instanceof Response) throw new Error(`refused: ${who.status}`);
  const res = await serveMcp(req, who as McpWho, backend);
  const text = await res.text();
  answers.push(text);
  return { status: res.status, text };
}
export async function rpc(o: Who, method: string, params: object) {
  const { text } = await raw(o, JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }));
  return JSON.parse(/^data: (.+)$/m.exec(text)?.[1] ?? text) as any;
}
export const call = (name: string, args: object, o: Who = PERSON) => rpc(o, "tools/call", { name, arguments: args });
export const value = async (name: string, args: object) => {
  const r = (await call(name, args)).result;
  expect(r.isError ?? false, r.content[0].text).toBe(false);
  return r.structuredContent;
};
export const refusal = async (name: string, args: object) => {
  const r = (await call(name, args)).result;
  expect(r.isError).toBe(true);
  return JSON.parse(r.content[0].text);
};
export const tools = async (o: Who) => (await rpc(o, "tools/list", {})).result.tools as { name: string; description?: string; annotations?: Record<string, unknown> }[];
export const trace = () => JSON.stringify({ answers, logs, stores: everyStore() });
