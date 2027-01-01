// 定時の run で agy を使う台（docs/09）を、台帳と台の Durable Object、偽の container、偽の GitHub の上で通す
import { expect, test } from "bun:test";
import { agyUnitId } from "../../lib/agy";
import { msg } from "../../lib/messages";
import { api, boxOf, clock, endTask, github, MIN, pass, redeploy, reset, run, stored, until } from "./cluster";

const AGY = { command: ["action-agy", "-p", "Reply with OK"], timeoutMinutes: 10, agy: true };
const FILE = JSON.stringify({ tasks: { check: AGY, other: AGY, plain: { command: ["true"], timeoutMinutes: 5 } } });
const ALLOWED = { MAX_CONTAINERS: "4", AGY_TASKS: "Octo/App:check,octo/app:other" };
const ask = (task: string, input: string | null = null) => api.createRun({ repo: "octo/app", task, input, source: null }, "t_1", null);
type Agy = {
  openAgy(repo: string): Promise<{ ok: boolean; error?: unknown }>;
  stopAgy(repo: string): Promise<{ ok: boolean }>;
  startEnvironment(env: string): Promise<{ ok: boolean; error?: unknown }>;
  agyView(): Promise<{ repo: string; phase: string; environment: string | null }[]>;
};
const agy = () => api as unknown as Agy;
const unit = () => agyUnitId("octo/app");
const ended = (id: string) => until("the run ends", () => ["done", "failed", "cancelled"].includes(run(id).state), 30 * MIN);

async function setup(vars: Record<string, string> = ALLOWED) {
  await reset(vars);
  github.tasksFile = FILE;
}
async function accepted(task: string, input: string | null = null) {
  const r = await ask(task, input);
  expect(r.status).toBe(202);
  return r.run!.id;
}
async function launched(id: string) {
  await until("the command starts", () => run(id).state === "running" && boxOf(run(id).container!).tasks[id] !== undefined);
  return boxOf(run(id).container!).tasks[id]!;
}
const stopped = async (id: string) => until("the agy container stops", () => !boxOf(id).up, 10 * MIN);
const running = async () => {
  const node = `container:${await unit()}`;
  await until("the agy container runs", () => stored<{ phase: string }>("session", node)?.phase === "running");
};
const phase = async () => (await agy().agyView())[0].phase;

/** 持ち主がログインのコンテナを開き、画面でログインして、保存して止める */
async function signIn() {
  expect(await agy().openAgy("octo/app")).toMatchObject({ ok: true });
  await running();
  boxOf(await unit()).home.agyLogin = "signed-in";
  expect(await agy().stopAgy("octo/app")).toMatchObject({ ok: true });
  await stopped(await unit());
}

test("許した task は、repo ごとの agy の台で走り、命令に agy の印を渡す。指定の無い task は今までどおり run の台", async () => {
  await setup();
  await signIn();
  const id = await accepted("check");
  expect(run(id).container).toBe(await unit());
  expect(stored(`unitRepo:${await unit()}`)).toEqual({ repo: "octo/app" });
  const t = await launched(id);
  expect(t.launch.agy).toBe(true);
  expect(boxOf(await unit()).home.agyLogin).toBe("signed-in");
  const plain = await accepted("plain");
  expect(run(plain).container).toStartWith("run-");
  expect((await launched(plain)).launch.agy).toBeUndefined();
});

test("持ち主が許していない repo と task は 403 で断り、何も並べない。並んだ後に許可を外した run は走らせない", async () => {
  await setup({ MAX_CONTAINERS: "4", AGY_TASKS: "octo/app:other,octo/else:check" });
  expect(await ask("check")).toMatchObject({ status: 403, error: msg("agy_not_allowed", { repo: "octo/app" }) });
  expect(stored<string[]>("runIds") ?? []).toEqual([]);
  expect(await agy().openAgy("octo/none")).toMatchObject({ ok: false, error: msg("agy_not_allowed", { repo: "octo/none" }) });

  await setup();
  expect(await agy().openAgy("octo/app")).toMatchObject({ ok: true });
  await running();
  const id = await accepted("check");
  redeploy({ AGY_TASKS: "" });
  await agy().stopAgy("octo/app");
  await ended(id);
  expect(run(id)).toMatchObject({ state: "failed", error: { kind: "auth", message: msg("agy_not_allowed", { repo: "octo/app" }) } });
});

test("ログインは退避して次の起動に戻し、ホームのほかの物は持ち越さない。run が終われば台を止める", async () => {
  await setup();
  await signIn();
  const first = await accepted("check");
  const t = await launched(first);
  const home = boxOf(await unit()).home;
  home.repos.push("planted/by-run");
  home.claude = { planted: "hook" };
  endTask(t);
  await ended(first);
  await stopped(await unit());
  const second = await accepted("check");
  await launched(second);
  const again = boxOf(await unit()).home;
  expect(again.agyLogin).toBe("signed-in");
  expect(again.repos).not.toContain("planted/by-run");
  expect(again.claude).toEqual({});
});

test("同じ repo の agy の run は1件ずつ、台を起こし直して走らせる", async () => {
  await setup();
  await signIn();
  const a = await accepted("check");
  const t = await launched(a);
  const b = await accepted("other");
  await pass(3 * MIN);
  expect(run(b).state).toBe("queued");
  const boots = boxOf(await unit()).boots;
  endTask(t);
  await ended(a);
  await launched(b);
  expect(boxOf(await unit()).boots).toBe(boots + 1);
});

test("人がログインのコンテナを開いている間は run を始めず、run がある間は開けない。待ちの run を中止しても台は止めない", async () => {
  await setup();
  expect(await agy().openAgy("octo/app")).toMatchObject({ ok: true });
  await running();
  const id = await accepted("check");
  await pass(3 * MIN);
  expect(run(id).state).toBe("queued");
  expect(await agy().openAgy("octo/app")).toMatchObject({ ok: false, error: msg("agy_busy") });
  expect((await api.cancelRun(id, "t_1")).ok).toBe(true);
  await pass(1 * MIN);
  expect(await phase()).toBe("running");
});

test("止まった台の画面の「起こす」と MCP の start_container の道では、agy の台を起こさない", async () => {
  await setup();
  await signIn();
  const env = Object.entries(stored<Record<string, string>>("environments")!).find(([, id]) => id.startsWith("agy-"))![0];
  expect(await agy().startEnvironment(env)).toMatchObject({ ok: false, error: msg("agy_open_from_page") });
  expect(boxOf(await unit()).up).toBe(false);
});

test("ログインが無い、切れたときは、auth で failed にして、やり直さない", async () => {
  await setup();
  const id = await accepted("check");
  endTask(await launched(id), { signedOut: true, exitCode: null });
  await ended(id);
  expect(run(id)).toMatchObject({ state: "failed", error: { kind: "auth", message: msg("agy_signed_out") } });
  await pass(5 * MIN);
  expect(stored<string[]>("runIds")).toEqual([id]);
  await stopped(await unit());
  expect(stored("backups", `container:${await unit()}`)).toBeUndefined();
  expect(clock()).toBeGreaterThan(0);
});

test("agy の台の会話は履歴に控えない。main の ~/.claude の写しは渡さない", async () => {
  await setup();
  await signIn();
  const u = await unit();
  expect(await (api as unknown as { unitRead(id: string, key: string): Promise<unknown> }).unitRead(u, "claudeConfig").catch(() => "not running")).not.toBeObject();
  const id = await accepted("check");
  await launched(id);
  const node = stored<{ id: string }>("session", `container:${u}`)!;
  const unitSessions = api as unknown as { unitSessions(id: string, session: string, batch: unknown): Promise<unknown>; unitRead(id: string, key: string): Promise<unknown> };
  expect(await unitSessions.unitSessions(u, node.id, { list: { projects: [], threads: [{ threadId: "mcp:forged" }] } })).toEqual({ read: [] });
  expect(stored("sess:mcp:forged")).toBeUndefined();
  expect(await unitSessions.unitRead(u, "claudeConfig")).toBeUndefined();
  expect(await unitSessions.unitRead(u, "t3Providers")).toEqual({ codex: false, antigravity: true });
});
