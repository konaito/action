// コンテナの中から、本人の権限の MCP の道具（docs/06-mcp.md の「コンテナから届かないこと」）に届く道を塞いでいること
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { EGRESS_HOSTS } from "../lib/egress";
import { discoverTools } from "../lib/mcp-discover";
import { McpRegistry } from "../lib/mcp-registry";
import { GATEWAY_HEADER } from "../lib/mcp-servers";
import { looksLikeCredential, looksSecret } from "../lib/secret-values";

const OWN = "https://action.example.com";
const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

test("Worker が値を付けるために受けるのは GitHub と Anthropic と中継の架空のホストだけで、自分のホストは受けない", () => {
  // egress の一覧そのものは test/egress.test.ts が固定する
  expect(read("lib/egress-intercept.ts")).toContain("for (const host of [...EGRESS_HOSTS, MCP_GATEWAY_HOST]) await container.interceptOutboundHttps(host, handler);");
  expect(read("lib/egress-intercept.ts").match(/interceptOutbound/g)?.length).toBe(1);
  expect((EGRESS_HOSTS as readonly string[]).some((h) => h.endsWith("example.com"))).toBe(false);
});

test("コンテナの Claude Code は、/api/mcp で終わる MCP のサーバを使わない", () => {
  const settings = JSON.parse(read("container/managed-settings.json"));
  expect(settings.deniedMcpServers).toEqual([{ serverUrl: "*://*/api/mcp" }, { serverUrl: "*://*/api/mcp/*" }, { serverUrl: "*://*/api/mcp?*" }]);
  expect(settings.disableClaudeAiConnectors).toBe(true);
});

test("自分自身は、外部の MCP に登録も、ログインも、中継もしない", async () => {
  const data = new Map<string, unknown>();
  const kv = {
    get: async (k: string) => data.get(k),
    put: async (k: string, v: unknown) => void data.set(k, v),
    delete: async (k: string) => data.delete(k),
    list: async ({ prefix }: { prefix: string }) => new Map([...data].filter(([k]) => k.startsWith(prefix))),
  };
  const make = (own: string) => new McpRegistry(kv as never, btoa("s".repeat(32)), async () => [], undefined, (async () => { throw new Error("must not be sent"); }) as unknown as typeof fetch, own);
  const url = `${OWN.toUpperCase().replace("HTTPS", "https")}/api/mcp`;
  const server = { name: "self", url, token: "token-1234", tools: [{ name: "list_runs", readOnly: true }] };
  expect(await make(OWN).set(server)).toMatchObject({ ok: false, error: { code: "mcp_server_url_own" } });
  expect(await make(OWN).connect({ name: "self", url, redirectUri: `${OWN}/action/oauth/callback`, browser: "b" })).toMatchObject({ ok: false, error: { code: "mcp_server_url_own" } });
  // 公開先を知らない版で登録したものも、呼ぶときに断る
  expect((await make("").set(server)).ok).toBe(true);
  expect(await make(OWN).mcpOpen("self", "list_runs", { container: "main" })).toMatchObject({ ok: false });
});

test("登録のときに道具の一覧を読む要求にも、中継の印を付ける", async () => {
  const marks: (string | null)[] = [];
  await discoverTools("https://mcp.example.com/mcp", "t", (async (_u: string, init: RequestInit) => (marks.push(new Headers(init.headers).get(GATEWAY_HEADER)), new Response(null, { status: 401 }))) as unknown as typeof fetch);
  expect(marks).toEqual(["1"]);
});

test("秘密と見える名前と値の見分け", () => {
  for (const [name, value] of [["API_KEY", "a"], ["X", "ghp_" + "a1".repeat(18)], ["X", "https://hooks.slack.com/services/T/B/x"], ["X", "postgres://u:p@db/x"], ["X", "d41d8cd98f00b204".repeat(2)]]) expect([name, value, looksSecret(name, value)]).toEqual([name, value, true]);
  for (const [name, value] of [["REPORT_URL", "https://api.example.com/v2/reports"], ["LOG_LEVEL", "debug"], ["TIMEZONE", "Asia/Tokyo"], ["SPINNER", "1"], ["REGION", "ap-northeast-1"]]) expect([name, value, looksSecret(name, value)]).toEqual([name, value, false]);
  for (const v of ["123", "me/app#12", "0123456789abcdef0123456789abcdef01234567", "r_abc123"]) expect(looksLikeCredential(v)).toBe(false);
});
