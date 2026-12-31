// コンテナの中から、本人の権限の MCP の道具（docs/06-mcp.md の「コンテナから届かないこと」）に届く道を塞いでいること
import { expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { EGRESS_HOSTS } from "../lib/egress";
import { answerRefused, interceptRefused, isAdminRequest } from "../lib/egress-block";
import { discoverTools } from "../lib/mcp-discover";
import { McpRegistry } from "../lib/mcp-registry";
import { GATEWAY_HEADER } from "../lib/mcp-servers";
import { looksLikeCredential, looksSecret } from "../lib/secret-values";

const OWN = "https://action.example.com";
const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

test("自分のホストは、値を付けるホストに入れない", () => {
  expect((EGRESS_HOSTS as readonly string[]).includes("action.example.com")).toBe(false);
  expect((EGRESS_HOSTS as readonly string[]).includes("mcp-proxy.anthropic.com")).toBe(false);
});

const registered = async (origin: unknown) => {
  const https: string[] = [];
  const http: string[] = [];
  await interceptRefused(
    { interceptOutboundHttps: async (t) => void https.push(t), interceptOutboundHttp: async (t) => void http.push(t) },
    {} as Fetcher,
    origin,
  );
  return { https, http };
};
const https = (host: string) => [host, ...[2053, 2083, 2087, 2096, 8443].map((p) => `${host}:${p}`), `${host}.`];

test("公開先と claude.ai のコネクタの中継は、HTTPS の全部のポートと http を Worker に回す", async () => {
  const r = await registered(OWN);
  const hosts = ["mcp-proxy.anthropic.com", "action.example.com"];
  expect(r.https).toEqual(hosts.flatMap(https));
  expect(r.http).toEqual(hosts.flatMap((h) => [h, `${h}.`]));
  expect((await registered("")).https).toEqual(https("mcp-proxy.anthropic.com"));
  expect((await registered(undefined)).http).toEqual(["mcp-proxy.anthropic.com", "mcp-proxy.anthropic.com."]);
});

test("末尾のドットの形を登録できなくても、ほかの登録は残り、コンテナは起こせる", async () => {
  const done: string[] = [];
  const add = async (t: string) => {
    if (t.endsWith(".")) throw new Error("invalid hostname");
    done.push(t);
  };
  const warned = spyOn(console, "warn").mockImplementation(() => {});
  try {
    await interceptRefused({ interceptOutboundHttps: add, interceptOutboundHttp: add }, {} as Fetcher, OWN);
    expect(done).toContain("action.example.com:8443");
    expect(warned).toHaveBeenCalledTimes(2);
  } finally {
    warned.mockRestore();
  }
});

test("管理の道具を出すのは、コンテナから断れる形で公開先に届いた要求だけ", () => {
  const at = (url: string, httpProtocol?: string) => Object.assign(new Request(url), httpProtocol ? { cf: { httpProtocol } } : {});
  for (const protocol of [undefined, "HTTP/1.1", "HTTP/2"]) expect(isAdminRequest(at(`${OWN}/api/mcp`, protocol), OWN)).toBe(true);
  expect(isAdminRequest(at("https://ACTION.example.com:8443/api/mcp"), OWN)).toBe(true);
  for (const r of [at(`${OWN}/api/mcp`, "HTTP/3"), at("http://action.example.com/api/mcp"), at("http://action.example.com:8080/api/mcp"), at("https://action.example.com./api/mcp"), at("https://other.example.com/api/mcp")]) {
    expect([r.url, isAdminRequest(r, OWN)]).toEqual([r.url, false]);
  }
  for (const origin of ["", undefined, "not a url"]) expect(isAdminRequest(at(`${OWN}/api/mcp`), origin)).toBe(false);
});

test("Sandbox は start の前に、公開先を渡して登録する。全部の台が同じ道を通る", () => {
  expect(read("lib/egress-intercept.ts")).toContain("await interceptRefused(container, handler, this.env.PUBLIC_ORIGIN);");
  const entry = read("middleware/00.egress.ts");
  expect(entry.indexOf("await answerRefused(c.req.raw")).toBeGreaterThan(-1);
  expect(entry.indexOf("await answerRefused(c.req.raw")).toBeLessThan(entry.indexOf("return settingsMcp("));
});

const ask = async (url: string, origin: unknown = OWN, init: RequestInit = {}) => {
  const sent: Request[] = [];
  const res = await answerRefused(new Request(url, init), origin, async (r) => (sent.push(r), new Response("sent")));
  return { status: res?.status ?? null, sent };
};

test("公開先の /api/mcp は、大文字、末尾のドット、ポート、道の書き方、http を変えても断る", async () => {
  for (const url of [
    "https://action.example.com/api/mcp",
    "https://action.example.com/api/mcp/",
    "https://action.example.com/api/mcp/x",
    "https://action.example.com/api/mcp?a=1",
    "https://ACTION.Example.COM/api/mcp",
    "https://action.example.com./api/mcp",
    "https://action.example.com../api/mcp",
    "https://action%2eexample.com/api/mcp",
    "https://action.example.com:443/api/mcp",
    "https://action.example.com:8443/api/mcp",
    "http://action.example.com/api/mcp",
    "http://action.example.com:8080/api/mcp",
    "https://user:pw@action.example.com/api/mcp",
    "https://action.example.com/API/MCP",
    "https://action.example.com//api//mcp",
    "https://action.example.com/api/%6dcp",
    "https://action.example.com/api/%256dcp",
    "https://action.example.com/api%2fmcp",
    "https://action.example.com/api%5cmcp",
    "https://action.example.com/api\\mcp",
    "https://action.example.com/api/./mcp",
    "https://action.example.com/api/runs/../mcp",
    "https://action.example.com/api/runs/%2e%2e/mcp",
    "https://action.example.com/api/runs/..%2fmcp",
    "https://action.example.com/api/%zz",
  ]) {
    const r = await ask(url, OWN, { method: "POST", body: "{}" });
    expect([url, r.status, r.sent.length]).toEqual([url, 403, 0]);
  }
  for (const origin of ["https://ACTION.EXAMPLE.COM", "https://action.example.com."]) expect((await ask(`${OWN}/api/mcp`, origin)).status).toBe(403);
});

test("公開先のほかの道は、本文とヘッダを保って送り直し、中継の印を付ける", async () => {
  const r = await ask("https://action.example.com./api/runs?limit=1", OWN, { method: "POST", headers: { authorization: "Bearer yon_x", "cf-access-client-id": "id", [GATEWAY_HEADER]: "" }, body: "{}" });
  expect(r.status).toBe(200);
  const [sent] = r.sent;
  expect([sent.url, sent.method, sent.redirect]).toEqual(["https://action.example.com/api/runs?limit=1", "POST", "manual"]);
  expect([sent.headers.get("authorization"), sent.headers.get("cf-access-client-id"), sent.headers.get(GATEWAY_HEADER)]).toEqual(["Bearer yon_x", "id", "1"]);
  expect(await sent.text()).toBe("{}");
  for (const path of ["/", "/api/runs", "/api/runs/r_abc123", "/api/mcpx", "/x/api/mcp", "/.well-known/cloudflare-access-protected-resource/api/mcp"]) {
    expect([path, (await ask(`${OWN}${path}`)).sent.length]).toEqual([path, 1]);
  }
});

test("claude.ai のコネクタの中継は、どの道も断る。ほかのホストには手を出さない", async () => {
  for (const url of ["https://mcp-proxy.anthropic.com/v1/mcp/x", "http://MCP-PROXY.anthropic.com./", "https://mcp-proxy.anthropic.com:8443/v1/mcp/x"]) {
    expect([url, (await ask(url)).status]).toEqual([url, 403]);
    expect((await ask(url, "")).status).toBe(403);
  }
  for (const url of ["https://api.anthropic.com/v1/messages", "https://github.com/a/b", "https://mcp.example.com/api/mcp", "https://action.example.com.evil.example/api/mcp"]) {
    expect([url, (await ask(url)).status]).toEqual([url, null]);
  }
  expect((await ask(`${OWN}/api/mcp`, "")).status).toBeNull();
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
