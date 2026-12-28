// 隔離した run（tasks.json の isolated、#135）の台を、Sandbox が付ける props から中継と台帳の Durable Object まで通して見る。
// 台の中のコードは信用しない。中継が値を付けるか、台に何が置かれるか、台が送る知らせを台帳が受けるかを、台の外から確かめる
import { beforeEach, expect, test } from "bun:test";
import { CLAUDE_PURPOSE } from "../../lib/claude-auth";
import { seal } from "../../lib/crypto";
import { api, boxOf, bucket, clock, endTask, endTurn, everyStore, github, logs, MIN, node, pass, phaseOf, post, put, reset, run, stored, threadOf, until, type Task } from "./cluster";

const { CLAUDE_PLACEHOLDER, egressFrom, egressProps, githubPlaceholder, relay } = await import("../../lib/egress");
const { gateway } = await import("../../lib/mcp-gateway");
const { isIsolatedUnit } = await import("../../lib/fleet");
type Secrets = Awaited<ReturnType<Parameters<typeof relay>[2]>>;
type From = Parameters<typeof relay>[1];
type Store = Parameters<typeof gateway>[2];

const ledger = node("main") as unknown as Store & {
  egressSecrets(f: From): Promise<Secrets>;
  startEnvironment(env: string): Promise<{ ok: boolean }>;
  setMcp(s: object): Promise<{ ok: boolean }>;
  updateMcp(name: string, p: { runs?: boolean }): Promise<{ ok: boolean }>;
  unitRead(id: string, key: string): Promise<unknown>;
};
const SECRET_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
const TOKEN = "ghp_fake";
const CLAUDE = "sk-ant-oat01-" + "D".repeat(40);
const VALUE = "MARK-s3cr3t-0123456789";
const TASKS = JSON.stringify({
  tasks: {
    safe: { command: ["bun", "test"], timeoutMinutes: 10, isolated: true },
    ai: { command: ["claude", "-p", "hi"], timeoutMinutes: 10, isolated: true, claude: true },
    open: { command: ["true"], timeoutMinutes: 10 },
  },
});

const base = globalThis.fetch;
let seen: Request[] | null = null;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  if (seen) seen.push(new Request(input, init));
  return seen ? new Response("upstream") : base(input, init);
}) as typeof fetch;

const basic = (pass: string) => `Basic ${btoa(`x-access-token:${pass}`)}`;
/** token は値を付けて送った、none は値なしで送った、refused は Worker が断った */
async function through(container: string | undefined, url: string, method = "GET", body?: string) {
  seen = [];
  try {
    const req = new Request(url, { method, body: method === "GET" ? undefined : (body ?? "x"), headers: { authorization: basic(githubPlaceholder(null)) } });
    const res = await relay(req, egressFrom(egressProps(container))!, (f) => ledger.egressSecrets(f), async (_t, ids) => ids.map(() => "octo/app"));
    if (res.status === 403) return seen.length ? "sent?" : "refused";
    return seen[0].headers.get("authorization") === basic(TOKEN) ? "token" : "none";
  } finally {
    seen = null;
  }
}
async function claude(container: string | undefined) {
  seen = [];
  try {
    const req = new Request("https://api.anthropic.com/v1/messages", { method: "POST", body: "{}", headers: { authorization: `Bearer ${CLAUDE_PLACEHOLDER["setup-token"]}` } });
    await relay(req, egressFrom(egressProps(container))!, (f) => ledger.egressSecrets(f));
    return seen[0].headers.get("authorization") === `Bearer ${CLAUDE}` ? "token" : "none";
  } finally {
    seen = null;
  }
}
async function mcp(container: string | undefined) {
  const waiting: Promise<unknown>[] = [];
  let reached = false;
  const upstream = (async (_u: string, init: RequestInit) => {
    reached = true;
    return Response.json({ jsonrpc: "2.0", id: JSON.parse(String(init.body)).id, result: { content: [] } });
  }) as unknown as typeof fetch;
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search", arguments: {} } });
  const req = new Request("https://mcp-gateway.internal/notes", { method: "POST", headers: { "content-type": "application/json" }, body });
  await gateway(req, egressFrom(egressProps(container))!, ledger, (p) => void waiting.push(p), upstream);
  await Promise.all(waiting);
  return reached;
}

const CLONE: [string, string][] = [
  ["https://github.com/octo/app.git/info/refs?service=git-upload-pack", "GET"],
  ["https://github.com/octo/app.git/git-upload-pack", "POST"],
];
const q = (query: string) => JSON.stringify({ query });
/** 名前、URL、method、本文、期待。読みは値なしで送り、書き込みは断る */
const CLOSED: [string, string, string, string | undefined, "none" | "refused"][] = [
  ["push", "https://github.com/octo/app.git/git-receive-pack", "POST", undefined, "refused"],
  ["push の問い合わせ", "https://github.com/octo/app.git/info/refs?service=git-receive-pack", "GET", undefined, "refused"],
  ["LFS", "https://github.com/octo/app.git/info/lfs/objects/batch", "POST", undefined, "refused"],
  ["service の無い info/refs", "https://github.com/octo/app.git/info/refs", "GET", undefined, "none"],
  ["service を2つ書いた info/refs", "https://github.com/octo/app.git/info/refs?service=git-upload-pack&service=git-receive-pack", "GET", undefined, "none"],
  ["同じ owner の別の repo の clone", "https://github.com/octo/other.git/info/refs?service=git-upload-pack", "GET", undefined, "none"],
  ["同じ owner の別の repo の fetch", "https://github.com/octo/other.git/git-upload-pack", "POST", undefined, "none"],
  ["REST の読み", "https://api.github.com/repos/octo/app/contents/README.md", "GET", undefined, "none"],
  ["別の repo の REST の読み", "https://api.github.com/repos/octo/other", "GET", undefined, "none"],
  ["自分の名前", "https://api.github.com/user", "GET", undefined, "none"],
  ["issue を書く", "https://api.github.com/repos/octo/app/issues", "POST", undefined, "refused"],
  ["repository_dispatch", "https://api.github.com/repos/octo/app/dispatches", "POST", undefined, "refused"],
  ["ref の書き換え", "https://api.github.com/repos/octo/app/git/refs/heads/main", "PATCH", undefined, "refused"],
  ["PR のマージ", "https://api.github.com/repos/octo/app/pulls/1/merge", "PUT", undefined, "refused"],
  ["commit status", `https://api.github.com/repos/octo/app/statuses/${"a".repeat(40)}`, "POST", undefined, "refused"],
  ["リリースのファイル", "https://uploads.github.com/repos/octo/app/releases/1/assets?name=x", "POST", undefined, "refused"],
  ["GraphQL の query", "https://api.github.com/graphql", "POST", q("{ viewer { login } }"), "refused"],
  ["GraphQL の mutation", "https://api.github.com/graphql", "POST", q('mutation { mergePullRequest(input: {pullRequestId: "PR_1"}) { clientMutationId } }'), "refused"],
];
const closed = async (c: string | undefined) => Object.fromEntries(await CLOSED.reduce<Promise<[string, string][]>>(async (a, [name, url, method, body]) => [...(await a), [name, await through(c, url, method, body)]], Promise.resolve([])));
const CLOSED_WANT = Object.fromEntries(CLOSED.map(([name, , , , want]) => [name, want]));
const clones = async (c: string | undefined) => [await through(c, ...CLONE[0]), await through(c, ...CLONE[1])];

const taskOf = (id: string): Task | undefined => boxOf(run(id).container!).tasks[id];
async function accepted(task: string) {
  const r = await api.createRun({ repo: "octo/app", task, source: null }, "t_1", null);
  expect(r.status).toBe(202);
  return r.run!.id;
}
async function launched(id: string) {
  await until("the command starts", () => run(id).state === "running" && taskOf(id) !== undefined);
  return taskOf(id)!;
}
const ended = (id: string) => until("the run ends", () => ["done", "failed", "cancelled"].includes(run(id).state), 30 * MIN);
const units = () => Object.keys(stored<Record<string, unknown>>("boxes") ?? {});
const gone = (unit: string) => until(`${unit} is gone`, () => !units().includes(unit) && phaseOf(`container:${unit}`) === "stopped");

beforeEach(async () => {
  await reset({ MAX_CONTAINERS: "4" });
  github.tasksFile = TASKS;
  put("apiKey", { box: await seal(CLAUDE, SECRET_KEY, CLAUDE_PURPOSE["setup-token"]), savedAt: 1, kind: "setup-token" });
});

test("隔離した run の台は、その repo の clone と fetch にだけ値が付く。隔離していない run の台は今までどおり", async () => {
  const id = await accepted("safe");
  const unit = run(id).container!;
  expect(isIsolatedUnit(unit)).toBe(true);
  await launched(id);
  expect(await clones(unit)).toEqual(["token", "token"]);
  expect(await closed(unit)).toEqual(CLOSED_WANT);

  const open = await accepted("open");
  expect(isIsolatedUnit(run(open).container)).toBe(false);
  await launched(open);
  expect(await through(run(open).container, "https://github.com/octo/app.git/git-receive-pack", "POST")).toBe("token");
  expect(await through(run(open).container, "https://api.github.com/repos/octo/app/pulls/1/merge", "PUT")).toBe("token");
});

test("断った記録に道を出さない。命令が input を URL に入れても、中継のログに残らない", async () => {
  const id = await accepted("safe");
  await launched(id);
  await through(run(id).container, "https://api.github.com/repos/octo/app/issues/MARKPATH", "POST");
  await through(run(id).container, "https://api.github.com/repos/octo/app/contents/MARKPATH");
  expect(logs.some((l) => l.startsWith(`egress narrowed: ${run(id).container} POST api.github.com`))).toBe(true);
  expect(logs.join("\n")).not.toContain("MARKPATH");
});

test("Claude の値は、claude が true の隔離した run にだけ付く", async () => {
  const [safe, ai] = [await accepted("safe"), await accepted("ai")];
  await launched(safe);
  await launched(ai);
  expect([await claude(run(safe).container), await claude(run(ai).container)]).toEqual(["none", "token"]);
  expect(await closed(run(ai).container)).toEqual(CLOSED_WANT);
});

test("台帳の記録が欠けた台と、終わった run の台には、clone の値も Claude の値も付けない", async () => {
  const id = await accepted("ai");
  const unit = run(id).container!;
  const t = await launched(id);
  const record = stored<object>(`isoUnit:${unit}`)!;
  put(`isoUnit:${unit}`, undefined);
  expect([...(await clones(unit)), await claude(unit)]).toEqual(["none", "none", "none"]);
  expect(await closed(unit)).toEqual(CLOSED_WANT);
  put(`isoUnit:${unit}`, record);
  expect(await clones(unit)).toEqual(["token", "token"]);
  endTask(t);
  await ended(id);
  expect([...(await clones(unit)), await claude(unit)]).toEqual(["none", "none", "none"]);
});

test("台帳が範囲を返し間違えても、隔離した台の id なら中継が書き込みに値を付けない", async () => {
  const wrong = async (): Promise<Secrets> => ({ claude: null, github: [{ owner: null, token: TOKEN }], scope: { repo: "octo/app" } });
  const none = async (): Promise<Secrets> => ({ claude: null, github: [{ owner: null, token: TOKEN }] });
  for (const answer of [wrong, none]) {
    seen = [];
    const req = new Request("https://github.com/octo/app.git/git-receive-pack", { method: "POST", body: "x", headers: { authorization: basic(githubPlaceholder(null)) } });
    const res = await relay(req, { container: "iso-x" }, answer);
    expect([res.status, seen.length]).toEqual([403, 0]);
    seen = null;
  }
});

test("名前の読めない要求には、隔離した台が動いている間だけ何も付けず、MCP も通さない", async () => {
  await ledger.setMcp({ name: "notes", url: "https://mcp.example.com/mcp", token: "tok-12345678", tools: [{ name: "search", readOnly: true }] });
  await ledger.updateMcp("notes", { runs: true });
  expect([await through(undefined, ...CLONE[0]), await mcp(undefined)]).toEqual(["token", true]);
  const id = await accepted("ai");
  await launched(id);
  expect([...(await clones(undefined)), await claude(undefined), await mcp(undefined)]).toEqual(["none", "none", "none", false]);
  expect([await through("main", ...CLONE[0]), await claude("main")]).toEqual(["token", "token"]);
  endTask(taskOf(id)!);
  await gone(run(id).container!);
  expect([await through(undefined, ...CLONE[0]), await mcp(undefined)]).toEqual(["token", true]);
});

test("外部の MCP は、run に許したサーバでも、隔離した台からは通さない。名前も台に置かない", async () => {
  await ledger.setMcp({ name: "notes", url: "https://mcp.example.com/mcp", token: "tok-12345678", tools: [{ name: "search", readOnly: true }] });
  await ledger.updateMcp("notes", { runs: true });
  const [safe, open] = [await accepted("safe"), await accepted("open")];
  await launched(safe);
  await launched(open);
  expect([await mcp(run(safe).container), await mcp(run(open).container)]).toEqual([false, true]);
  const given = (id: string) => boxOf(run(id).container!).given.get("mcp")?.ACTION_MCP ?? "";
  expect([given(safe), given(open).includes("notes")]).toEqual(["", true]);
  await ledger.setMcp({ name: "later", url: "https://mcp.example.com/later", token: "tok-12345678", tools: [{ name: "search", readOnly: true }] });
  expect([given(safe), given(open).includes("later")]).toEqual(["", true]);
  endTask(taskOf(safe)!);
  await ended(safe);
  expect(await mcp(run(safe).container)).toBe(false);
});

test("repo の環境変数、main の ~/.claude の写し、ほかの owner の目印を台に置かない。動いている間に保存し直しても配らない", async () => {
  put("githubTokens", [...stored<object[]>("githubTokens")!, { owner: "secret-org", kind: "pat", user: { id: 2, login: "other-login", name: null }, box: await seal("ghp_other", SECRET_KEY, "github-token"), savedAt: 1 }]);
  put("claudeConfig", { fingerprint: "x", copies: [{ object: "claude-config/x.bin", keyBox: "", size: 1, at: 1 }] });
  await api.setRepoEnv("octo/app", "REPORT_TOKEN", VALUE);
  await api.setRepoEnv("octo/other", "OTHER_TOKEN", VALUE);
  const [safe, open] = [await accepted("safe"), await accepted("open")];
  const t = await launched(safe);
  await launched(open);
  const [isolated, plain] = [boxOf(run(safe).container!), boxOf(run(open).container!)];
  await api.setRepoEnv("octo/app", "LATER_TOKEN", VALUE);
  expect([isolated.log.includes("repo-env.mjs put"), plain.log.includes("repo-env.mjs put")]).toEqual([false, true]);
  expect(await ledger.unitRead(isolated.id, "claudeConfig")).toBeUndefined();
  expect(await ledger.unitRead(plain.id, "claudeConfig")).toBeDefined();
  expect(isolated.given.get("github.mjs apply")!.AGENT_CLOUD_GITHUB).toContain(githubPlaceholder(null));
  expect(isolated.given.get("github.mjs apply")!.AGENT_CLOUD_GITHUB).not.toContain("secret-org");
  expect(t.launch.env).toEqual({});
  expect(JSON.stringify([...isolated.given.values()])).not.toContain("MARK");
});

test("台が送る履歴、足りない環境変数、environmentId を受けない。退避もしない", async () => {
  expect((await api.start()).ok).toBe(true);
  await until("main running", () => phaseOf("main") === "running");
  const id = await accepted("safe");
  const unit = run(id).container!;
  await until("the container is up", () => boxOf(unit).up);
  const box = boxOf(unit);
  box.home.environment = boxOf("main").home.environment;
  const t = await launched(id);
  box.home.threads.fake = { threadId: "fake", title: "x", branch: "x", status: "running", runCount: 1, reply: "", failure: "", sent: [], killed: 0, updatedAt: clock(), pulls: [{ repository: "octo/app", number: 1, url: "https://github.com/octo/app/pull/1", state: "open" }] };
  box.envNeed.push({ repo: "octo/app", names: ["FAKE_NAME"], thread: null });
  box.starts.push({ repo: "octo/app", reason: "MARKSTART", thread: "fake" });
  await pass(3 * MIN);
  expect(run(id).state).toBe("running");
  expect(stored("sess:fake")).toBeUndefined();
  expect(JSON.stringify(stored("env:octo/app") ?? null)).not.toContain("FAKE_NAME");
  expect(Object.values(stored<Record<string, string>>("environments") ?? {})).not.toContain(unit);
  expect(stored<{ environment?: string }>("session", `container:${unit}`)?.environment).toBeUndefined();
  expect(logs.join("\n")).not.toContain("MARKSTART");
  endTask(t);
  await gone(unit);
  expect([...bucket.keys()].filter((k) => k.includes(unit))).toEqual([]);
  expect(box.log).not.toContain("state.mjs save");
});

test("run が終わると、台の中でターンが動いているように見えても台を止める。続きの run を置かず、次の run は別の台で動く", async () => {
  const id = await accepted("safe");
  const unit = run(id).container!;
  const t = await launched(id);
  boxOf(unit).home.threads.fake = { threadId: "fake", title: "x", branch: "x", status: "running", runCount: 1, reply: "", failure: "", sent: [], killed: 0, updatedAt: clock() };
  endTask(t);
  await ended(id);
  const at = clock();
  await gone(unit);
  expect(clock() - at).toBeLessThan(MIN);
  expect(boxOf(unit).up).toBe(false);
  expect(await api.sendMessage(id, "go on", "t_1", null)).toMatchObject({ status: 409, error: { code: "run_no_thread" } });
  expect(run(await accepted("safe")).container).not.toBe(unit);
});

test("中止しても台を止める。隔離していない run の台は、終わった後も今までどおり3分残る", async () => {
  const id = await accepted("safe");
  await launched(id);
  expect(await api.cancelRun(id, "t_1")).toMatchObject({ ok: true });
  await gone(run(id).container!);

  const open = await accepted("open");
  endTask(await launched(open));
  await ended(open);
  await pass(MIN);
  expect(phaseOf(`container:${run(open).container}`)).toBe("running");
});

test("issue の run は、隔離した台に置かれない", async () => {
  const id = await accepted("safe");
  await launched(id);
  const r = await post();
  await until("the issue run runs", () => run(r.id).state === "running");
  expect(run(r.id).container).not.toBe(run(id).container);
  expect(isIsolatedUnit(run(r.id).container)).toBe(false);
  endTurn(threadOf(run(r.id)));
  expect(Object.keys(everyStore()).filter((n) => n.startsWith("container:iso-"))).toHaveLength(1);
});
