// Durable Object と /api/runs の routes を、偽のストレージ、コンテナ、GitHub の上で動かす土台。
// mock.module は同じプロセスの試験の全部に効くので、test/runs-flow.test.ts が別のプロセスで流す
import { mock } from "bun:test";
import { createHash } from "node:crypto";
import { Hono } from "hono";
import { seal } from "../../lib/crypto";

export const HOST = "https://action.example.com";
const SECRET = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));

export type Waiting = { head: Record<string, unknown>; items: Record<string, unknown>[]; requests: Record<string, unknown[]> };
export const t3 = {
  threads: 0,
  sent: [] as string[],
  view: {} as Waiting,
  failRequests: false,
  list: [] as Record<string, unknown>[],
  projects: [] as Record<string, unknown>[],
  heads: {} as Record<string, Record<string, unknown>>,
  reads: [] as string[],
  down: false,
};
/** 偽の state.mjs prune。reply が無い worktree は消せたことにする */
export const pruned = { calls: [] as string[], reply: {} as Record<string, unknown> };
/**
 * 偽の container/park.mjs と、偽のホーム（パスから中身への表）。looks は look の答えで、命令は calls に順に残る。
 * fail に命令の名前を入れると、その命令が終了コード1で落ちる
 */
export const parks = { home: new Map<string, string>(), looks: {} as Record<string, unknown>, calls: [] as string[], fail: new Set<string>(), file: new Uint8Array(), incoming: new Uint8Array() };
/** github.mjs open（repo を開く命令）が呼ばれたときに、偽のホームにあったパス。呼ばれた回ごとに1つ */
export const opens: string[][] = [];
/** 偽の R2。failPut は書き込みを落とし、tamper は読み戻す中身を1バイト変え、missing は読み出しを null にする */
export const r2 = { objects: new Map<string, Uint8Array>(), failPut: false, tamper: false, missing: false };
export const comments: string[] = [];
/** 偽の container/task.mjs の read が返す状態 */
export const task = { seen: { state: "running", exitCode: null, signal: null, timedOut: false, stopped: false, lost: false, spawnError: null, bytes: 0, tail: "", startedAt: 1, endedAt: null } as Record<string, unknown> };
export const HEAD = "c".repeat(40);
export const logs: string[] = [];

const store = new Map<string, unknown>();
export const keys = () => [...store.keys()];
export const stored = (key: string) => structuredClone(store.get(key));
export const put = (key: string, v: unknown) => void store.set(key, structuredClone(v));
export const remove = (key: string) => void store.delete(key);
const storage = {
  get: async (k: string | string[]) => (Array.isArray(k) ? new Map(k.filter((x) => store.has(x)).map((x) => [x, stored(x)])) : stored(k)),
  put: async (k: string, v: unknown) => put(k, v),
  delete: async (k: string) => store.delete(k),
  list: async ({ prefix }: { prefix: string }) => new Map(keys().filter((k) => k.startsWith(prefix)).map((k) => [k, stored(k)])),
  getAlarm: async () => null,
  setAlarm: async () => {},
  deleteAlarm: async () => {},
};

const bytes = (s: string) => new TextEncoder().encode(s).buffer;
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const readAll = async (s: ReadableStream<Uint8Array>) => new Uint8Array(await new Response(s).arrayBuffer());
function park(argv: string[]): unknown {
  const at = argv.indexOf("/opt/agent-cloud/park.mjs");
  const [cmd, ...args] = argv.slice(at + 1);
  parks.calls.push(cmd === "look" ? `look ${args[0]}` : cmd);
  if (parks.fail.has(cmd)) return null;
  if (cmd === "look") return parks.looks[args[0]] ?? { ok: false, reason: "missing" };
  if (cmd === "pack") {
    parks.file = new TextEncoder().encode(JSON.stringify(args.map((p) => [p, parks.home.get(p)])));
    return { ok: true, path: "/tmp/agent-cloud/park.bin", size: parks.file.length, sha256: sha256(parks.file), ms: 1, paths: args, bytes: 100 };
  }
  if (cmd === "drop") {
    const dropped = args.filter((p) => parks.home.delete(p)).length;
    return { dropped, missing: args.length - dropped };
  }
  let files: [string, string][];
  try {
    files = JSON.parse(new TextDecoder().decode(parks.incoming));
  } catch {
    return null;
  }
  const taken = args.find((p) => parks.home.has(p));
  if (taken) return { ok: false, reason: "exists", path: taken };
  for (const [p, v] of files) parks.home.set(p, v);
  return { ok: true, ms: 1, checkMs: 1, size: parks.incoming.length };
}
async function exec(argv: string[]) {
  const line = argv.join(" ");
  let out = "{}";
  if (line.includes("park.mjs")) {
    const r = park(argv);
    if (r === null) return { exitCode: 1, stdout: new ArrayBuffer(0), stderr: bytes("the parked repository could not be handled") };
    return { exitCode: 0, stdout: bytes(JSON.stringify(r)), stderr: new ArrayBuffer(0) };
  }
  if (line.includes("github.mjs open")) {
    opens.push([...parks.home.keys()]);
    out = JSON.stringify({ path: "/home/node/work/octo/app", cloned: false, added: false });
  }
  else if (line.includes("t3 thread start")) out = JSON.stringify({ threadId: `mcp:${++t3.threads}`, projectId: "p", runId: "run:1" });
  else if (line.includes("t3 thread send")) t3.sent.push(argv.at(-2)!);
  else if (line.includes("repo-env.mjs take")) out = "[]";
  else if (line.includes("state.mjs prune")) {
    pruned.calls.push(argv.slice(-2).join(" "));
    out = JSON.stringify(pruned.reply[argv.at(-1)!] ?? { removed: true });
  } else if (line.includes("task.mjs start")) out = JSON.stringify({ started: true });
  else if (line.includes("task.mjs read")) out = JSON.stringify(task.seen);
  return { exitCode: 0, stdout: bytes(out), stderr: new ArrayBuffer(0) };
}
function tool(name: string, args: Record<string, unknown>) {
  if (name === "t3_thread_list" && t3.down) return null;
  // 本物の t3 は、titleContains を渡すと題で絞る。絞らないと、run の始めが、ほかの会話を自分の会話と取り違える
  if (name === "t3_thread_list") return { threads: t3.list.filter((t) => typeof args.titleContains !== "string" || String((t as { title?: unknown }).title ?? "").includes(args.titleContains)) };
  if (name === "t3_project_list") return { projects: t3.projects };
  if (name === "t3_thread_read" && (args.threadId as string) in t3.heads) {
    t3.reads.push(args.threadId as string);
    return { thread: t3.heads[args.threadId as string] };
  }
  if (name === "t3_thread_read") {
    const items = t3.view.items.filter((i) => args.afterPosition === undefined || (i.position as number) > (args.afterPosition as number));
    return { thread: { ...t3.view.head, itemCount: t3.view.items.length, threadId: args.threadId }, items: args.view === "activity" ? items.slice(0, args.limit as number) : [] };
  }
  if (name === "t3_pending_request" && args.action === "read" && !t3.failRequests) return { requestId: args.requestId, questions: t3.view.requests[args.requestId as string] };
  return null;
}
async function mcp(req: Request) {
  const b = (await req.json()) as { id: number; method: string; params: { name: string; arguments: Record<string, unknown> } };
  const value = b.method === "tools/call" ? tool(b.params.name, b.params.arguments) : {};
  return Response.json({ jsonrpc: "2.0", id: b.id, result: value ? { structuredContent: value } : { isError: true, content: [{ text: "the request is gone" }] } });
}

let instance: unknown;
let Workspace: new (ctx: unknown, env: unknown) => unknown;
mock.module("cloudflare:workers", () => ({ DurableObject: class { constructor(readonly ctx: unknown, readonly env: unknown) {} } }));
mock.module("void/durable", () => ({ defineDurableObject: (d: { class: typeof Workspace }) => ((Workspace = d.class), { get: () => instance }) }));
// Workers にだけある口。bun には無いので、同じ動きのものを置く
Object.assign(globalThis, {
  FixedLengthStream: class extends TransformStream<Uint8Array, Uint8Array> {
    constructor(_length: number) {
      super();
    }
  },
});
Object.assign(crypto, {
  DigestStream: class extends WritableStream<Uint8Array> {
    digest: Promise<ArrayBuffer>;
    constructor() {
      const h = createHash("sha256");
      let done!: (v: ArrayBuffer) => void;
      super({ write: (c) => void h.update(c), close: () => done(new Uint8Array(h.digest()).buffer as ArrayBuffer) });
      this.digest = new Promise((ok) => (done = ok));
    }
  },
});
const bucket = {
  put: async (k: string, body: ReadableStream<Uint8Array>) => {
    const b = await readAll(body);
    if (r2.failPut) throw new Error("r2 put failed");
    r2.objects.set(k, b);
    return { size: b.length };
  },
  get: async (k: string) => {
    const b = r2.objects.get(k);
    if (!b || r2.missing) return null;
    const out = r2.tamper ? b.map((x, i) => (i === 0 ? x ^ 1 : x)) : b;
    return { size: out.length, body: new Blob([out as Uint8Array<ArrayBuffer>]).stream() };
  },
  delete: async (k: string) => void r2.objects.delete(k),
  list: async ({ prefix }: { prefix: string }) => ({ objects: [...r2.objects.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key, uploaded: new Date() })), truncated: false }),
};
const files = {
  writeFile: async (path: string, body: unknown) => {
    if (path.endsWith("/park-in.bin")) parks.incoming = await readAll(body as ReadableStream<Uint8Array>);
  },
  readFile: async (path: string) => ({ body: path.endsWith("/park.bin") ? (new Blob([parks.file as Uint8Array<ArrayBuffer>]).stream() as ReadableStream<Uint8Array>) : null }),
};
mock.module("void/storage", () => ({ createStorage: () => bucket }));
mock.module("void/sandbox", () => ({ VoidPlatformSandbox: class {}, getSandbox: async () => ({ running: async () => true, run: exec, fetch: (_port: number, req: Request) => mcp(req), files }) }));

const api: Record<string, unknown> = {
  "/repos/octo/app": { full_name: "octo/app", private: true, default_branch: "main", archived: false },
  "/repos/octo/app/pulls": [],
  "/repos/octo/app/branches/main": { name: "main", commit: { sha: HEAD } },
  "/repos/octo/app/contents/.action/tasks.json": { type: "file", encoding: "base64", content: btoa(JSON.stringify({ tasks: { report: { command: ["true"], timeoutMinutes: 5 } } })) },
};
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const req = new Request(input, init);
  const path = new URL(req.url).pathname;
  if (req.method === "POST" && path.endsWith("/comments")) {
    comments.push(await req.text());
    return Response.json({ id: 1 }, { status: 201 });
  }
  const n = /^\/repos\/octo\/app\/issues\/(\d+)$/.exec(path)?.[1];
  if (n) return Response.json({ number: Number(n), title: `issue ${n}`, body: "b", state: "open", comments: 0, author_association: "OWNER", user: { login: "octo" } });
  return path in api ? Response.json(api[path]) : Response.json({ message: "Not Found" }, { status: 404 });
}) as typeof fetch;
for (const level of ["log", "warn", "error"] as const) console[level] = (...a: unknown[]) => void logs.push(a.map(String).join(" "));

await import("../../durable-objects/workspace");
type Api = { createApiToken(name: string, repo: null, allow: string[], text: boolean): Promise<{ ok: true; value: string }>; runTick(): Promise<boolean>; history(q: object): Promise<unknown>; status(): Promise<unknown> };
export const workspace = new Workspace!({ storage, waitUntil: () => {} }, { AGENT_CLOUD_SECRET: SECRET }) as Api;
instance = workspace;

put("session", { id: "s", phase: "running", startedAt: Date.now(), lastTurnAt: Date.now(), turnActive: false, savedAt: Date.now(), marks: {}, tries: 0 });
put("githubTokens", [{ owner: null, kind: "pat", user: { id: 1, login: "octo", name: null }, box: await seal("ghp_fake", SECRET, "github-token"), savedAt: 1 }]);
put("mcpToken", await seal("reader", SECRET, "t3-mcp"));
const token = (await workspace.createApiToken("check", null, ["*"], true)).value;

const app = new Hono();
app.post("/api/runs", (await import("../../routes/api/runs")).POST as never);
app.get("/api/runs", (await import("../../routes/api/runs")).GET as never);
app.get("/api/runs/:id", (await import("../../routes/api/runs/[id]")).GET as never);
app.get("/action/runs/:id", (await import("../../routes/action/runs/[id]")).GET as never);
app.post("/api/runs/:id/messages", (await import("../../routes/api/runs/[id]/messages")).POST as never);
/** ログインした人が開く画面。API トークンは付けない */
export async function open(path: string) {
  const res = await app.request(`${HOST}${path}`);
  return { status: res.status, headers: res.headers, body: await res.text() };
}
export async function call(method: string, path: string, body?: unknown) {
  const res = await app.request(`${HOST}${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, retryAfter: res.headers.get("retry-after"), body: (await res.json()) as any };
}
