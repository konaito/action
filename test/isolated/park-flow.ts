// 動いていない repo を退避から分けて置く流れ（#3）を、Durable Object を通して流す。決まりは test/parked.test.ts
import { beforeEach, expect, setSystemTime, test } from "bun:test";
import type { Session } from "../../lib/history";
import { codeOf } from "../../lib/messages";
import type { Parked } from "../../lib/parked";
import { call, keys, logs, opens, parks, pruned, put, r2, remove, stored, t3, workspace } from "./world";

type Ledger = {
  syncSessions(): Promise<void>;
  pruneWorktrees(): Promise<void>;
  parkIdle(session: string): Promise<void>;
  parking: { afterRestore(savedAt: number): Promise<boolean>; wanted(): Promise<void> };
  openSession(threadId: string): Promise<{ ok: boolean; path?: string | null; phase?: string; error?: { code: string; args?: Record<string, unknown> } }>;
  history(q: object): Promise<{ sessions: (Session & { parked?: { error: unknown } })[] }>;
};
const ledger = workspace as unknown as Ledger;
const DAY = 24 * 3_600_000;
const now = Date.UTC(2026, 11, 27, 3);
const ROOT = "/home/node/work/octo/app";
const PATHS = ["work/octo/app", ".t3/worktrees/app/a", ".claude/projects/-home-node-work-octo-app"];
const row = (id: string) => stored(`sess:${id}`) as Session;
const parked = () => (stored("parked") ?? []) as Parked[];
const tick = () => workspace.runTick();
const get = async (id: string) => (await call("GET", `/api/runs/${id}`)).body.run;

/** main のプロジェクト p（根は ROOT）に、days 日前に動いた会話を置く */
function world(threads: Record<string, { days?: number; status?: string; row?: Record<string, unknown> }>) {
  for (const k of keys().filter((x) => x.startsWith("sess:") || x.startsWith("run:") || x === "parked" || x === "parkSkipped" || x === "runActive")) remove(k);
  t3.projects = [{ id: "p", workspaceRoot: ROOT, repositoryIdentity: { provider: "github", owner: "octo", name: "app" } }];
  t3.list = [];
  t3.heads = {};
  t3.sent.length = 0;
  for (const [threadId, g] of Object.entries(threads)) {
    const at = new Date(now - (g.days ?? 20) * DAY).toISOString();
    const t = { threadId, projectId: "p", title: threadId, status: g.status ?? "completed", createdAt: at, updatedAt: at, link: `https://action.example.com/threads/e/${threadId}` };
    t3.list.push(t);
    t3.heads[threadId] = { ...t, branch: "main", worktreePath: null, ...g.row };
  }
  parks.looks = { [ROOT]: { ok: true, paths: PATHS, bytes: 100, threads: Object.entries(threads).map(([id, g]) => ({ id, updatedAt: now - (g.days ?? 20) * DAY, active: false })) } };
}
const fill = () => PATHS.forEach((p, i) => parks.home.set(p, `v${i}`));
async function stopAndPark(session = "s") {
  await ledger.syncSessions();
  await ledger.parkIdle(session);
}
/** 終わった run を main に置く。その会話への続きは、main の見回りが送る */
const ended = (id: string, threadId: string) =>
  put(`run:${id}`, { id, repo: "octo/app", issue: 1, title: "t", source: null, model: null, state: "done", createdAt: 1, updatedAt: 1, branch: "b", base: "main", threadId, turns: 1, answered: 0, nudged: 0, retries: 0, tokenId: "t_1" });

/** 専用の台の枠は埋めてあるので、受けた run は並ぶ。それを、前の版が main に並べた run の形にする（#96）。main の見回りが repo を開いて始める */
async function queuedOnMain() {
  const { id } = (await call("POST", "/api/runs", { repo: "octo/app", issue: 7 })).body.run as { id: string };
  put(`run:${id}`, { ...(stored(`run:${id}`) as object), container: undefined });
  return id;
}

beforeEach(() => {
  setSystemTime(now);
  parks.home.clear();
  parks.calls.length = 0;
  opens.length = 0;
  parks.fail.clear();
  r2.objects.clear();
  Object.assign(r2, { failPut: false, tamper: false, missing: false });
  t3.down = false;
  t3.view = { head: { status: "completed", runCount: 1, pendingRequestCount: 0 }, items: [], requests: {} };
  pruned.calls = [];
  pruned.reply = {};
  put("session", { id: "s", phase: "running", startedAt: now, lastTurnAt: now, turnActive: false, savedAt: now, marks: {}, tries: 0 });
  put("boxes", { busy: { session: "s", startedAt: now, seenAt: Number.MAX_SAFE_INTEGER } });
  fill();
});

test("止める途中に、会話が全部14日動いていないプロジェクトを R2 に分けて置き、ホームから外す。履歴には、分けて置いてあることが出る", async () => {
  world({ a: {}, b: { days: 15 } });
  await stopAndPark();
  expect(row("a").root).toBe(ROOT);
  expect(parked()).toMatchObject([{ root: ROOT, paths: PATHS, threads: ["a", "b"], state: "parked", session: "s" }]);
  expect([...r2.objects.keys()]).toEqual([parked()[0].object]);
  expect(parked()[0].object.startsWith("workspaces/main/parked/")).toBe(true);
  expect([...parks.home.keys()]).toEqual([]);
  expect(parks.calls).toEqual([`look ${ROOT}`, "pack", "drop"]);
  const h = await ledger.history({ repo: null, state: null, q: null, limit: 100 });
  expect(h.sessions.map((s) => [s.threadId, s.parked])).toEqual([["b", { error: null }], ["a", { error: null }]]);
  expect(h.sessions.some((s) => "root" in s)).toBe(false);
  expect(logs.join("\n")).toContain("repo-parked");
});

test("13日前に動いた会話が1つでもあるプロジェクトと、run が使っている会話のあるプロジェクトは分けない", async () => {
  world({ a: {}, b: { days: 13 } });
  await stopAndPark();
  expect([parked(), parks.calls]).toEqual([[], []]);

  world({ a: {} });
  ended("r_done00001", "a");
  expect((await call("POST", "/api/runs/r_done00001/messages", { text: "続き" })).status).toBe(202);
  await stopAndPark();
  expect([parked(), parks.calls, [...parks.home.keys()]]).toEqual([[], [], PATHS]);
});

test("t3 の一覧を読めなかった停止では分けない", async () => {
  world({ a: {} });
  await ledger.syncSessions();
  t3.down = true;
  await stopAndPark();
  expect([parked(), parks.calls]).toEqual([[], []]);
});

test("R2 に書けなかった停止と、読み戻した中身が合わなかった停止では、ホームから外さない", async () => {
  world({ a: {} });
  r2.failPut = true;
  await stopAndPark();
  expect([parked(), r2.objects.size, [...parks.home.keys()]]).toEqual([[], 0, PATHS]);
  r2.failPut = false;
  r2.tamper = true;
  remove("parkSkipped");
  await stopAndPark();
  expect([parked(), r2.objects.size, [...parks.home.keys()]]).toEqual([[], 0, PATHS]);
  expect(parks.calls.filter((c) => c === "pack")).toHaveLength(2);
  expect(parks.calls).not.toContain("drop");
  r2.tamper = false;
  await stopAndPark();
  expect(parked()).toEqual([]);
  remove("parkSkipped");
  await stopAndPark();
  expect(parked()).toMatchObject([{ state: "parked" }]);
});

test("分けて置いた会話に API で続きを頼まれたら、戻してから送る", async () => {
  world({ a: {} });
  await stopAndPark();
  ended("r_done00001", "a");
  parks.calls.length = 0;
  const posted = await call("POST", "/api/runs/r_done00001/messages", { text: "続き" });
  expect(posted.status).toBe(202);
  await tick();
  expect(parks.calls).toEqual(["restore"]);
  expect([...parks.home.entries()]).toEqual(PATHS.map((p, i) => [p, `v${i}`]));
  expect(t3.sent).toEqual(["a"]);
  expect(await get(posted.body.run.id)).toMatchObject({ state: "running" });
  expect(parked()).toMatchObject([{ state: "restored" }]);
  expect(r2.objects.size).toBe(1);
});

test("戻せなければ、続きを送らず、1回やり直してから run を理由つきで失敗にする。R2 の物と控えは残す", async () => {
  world({ a: {} });
  await stopAndPark();
  ended("r_done00001", "a");
  const object = parked()[0].object;
  const cases = [
    ["parked_missing", "its copy is not in R2", () => (r2.missing = true), () => (r2.missing = false)],
    ["parked_restore_failed", "Could not bring octo/app back", () => parks.fail.add("restore"), () => parks.fail.clear()],
    ["parked_exists", "work/octo/app already exists", () => parks.home.set(PATHS[0], "new clone"), () => parks.home.delete(PATHS[0])],
  ] as const;
  let at = now;
  for (const [code, said, breakIt, fixIt] of cases) {
    breakIt();
    const posted = await call("POST", "/api/runs/r_done00001/messages", { text: "続き" });
    await tick();
    expect(await get(posted.body.run.id)).toMatchObject({ state: "queued" });
    setSystemTime((at += 61_000));
    await tick();
    const run = await get(posted.body.run.id);
    expect([code, run.state, run.error.code]).toEqual([code, "failed", "run_follow_up_failed"]);
    expect(run.error.message).toContain(said);
    expect(run.error.message.toLowerCase()).toContain("the conversation was not continued");
    expect(t3.sent).toEqual([]);
    expect([parked()[0].state, codeOf(parked()[0].error!), r2.objects.has(object)]).toEqual(["parked", code, true]);
    fixIt();
  }
  const h = await ledger.history({ repo: null, state: null, q: null, limit: 100 });
  expect(h.sessions.find((s) => s.threadId === "a")?.parked).toEqual({ error: { code: "parked_exists", args: { repo: "octo/app", path: PATHS[0] } } });
  const again = await call("POST", "/api/runs/r_done00001/messages", { text: "続き" });
  await tick();
  expect(await get(again.body.run.id)).toMatchObject({ state: "running" });
  expect(t3.sent).toEqual(["a"]);
  expect(parked()[0]).toMatchObject({ state: "restored" });
  expect(parked()[0].error).toBeUndefined();
});

test("main に並んでいた run は、分けて置いた repo を、開く前に戻す", async () => {
  world({ a: {} });
  await stopAndPark();
  const id = await queuedOnMain();
  parks.calls.length = 0;
  const threads = t3.threads;
  await tick();
  expect(parks.calls).toEqual(["restore"]);
  expect(opens).toEqual([PATHS]);
  expect(t3.threads).toBe(threads + 1);
  expect(await get(id)).toMatchObject({ state: "running" });
  expect(parked()).toMatchObject([{ state: "restored" }]);
});

test("main に並んでいた run が戻せなければ、repo を開かず、会話も始めずに、run を理由つきで失敗にする。R2 の物と控えは残す", async () => {
  world({ a: {} });
  await stopAndPark();
  const object = parked()[0].object;
  const threads = t3.threads;
  const cases = [
    ["parked_missing", "its copy is not in R2", () => (r2.missing = true), () => (r2.missing = false)],
    ["parked_restore_failed", "The copy in R2 was kept", () => parks.fail.add("restore"), () => parks.fail.clear()],
  ] as const;
  let at = now;
  for (const [code, said, breakIt, fixIt] of cases) {
    breakIt();
    const id = await queuedOnMain();
    for (let i = 0; i < 3 && ["queued", "starting"].includes((await get(id)).state); i++) {
      await tick();
      setSystemTime((at += 61_000));
    }
    const run = await get(id);
    expect([code, run.state]).toEqual([code, "failed"]);
    expect(run.error.message).toContain(said);
    expect(run.error.message.toLowerCase()).toContain("the conversation was not continued");
    expect(opens).toEqual([]);
    expect(t3.threads).toBe(threads);
    expect([...parks.home.keys()]).toEqual([]);
    expect([parked()[0].state, codeOf(parked()[0].error!), r2.objects.has(object)]).toEqual(["parked", code, true]);
    fixIt();
  }
});

test("履歴の「開く」は、動いていれば戻してから道を返す。戻せなければ理由を返す", async () => {
  world({ a: {} });
  await stopAndPark();
  r2.missing = true;
  expect(await ledger.openSession("a")).toMatchObject({ ok: false, error: { code: "parked_missing", args: { repo: "octo/app" } } });
  expect([...parks.home.keys()]).toEqual([]);
  r2.missing = false;
  expect(await ledger.openSession("a")).toMatchObject({ ok: true, path: "/threads/e/a", phase: "running" });
  expect([...parks.home.keys()].sort()).toEqual([...PATHS].sort());
  parks.calls.length = 0;
  expect(await ledger.openSession("a")).toMatchObject({ ok: true });
  expect(parks.calls).toEqual([]);
});

test("止まっているときの「開く」は、戻す印を付けて起こす。起動が、t3 を起こす前に戻す", async () => {
  world({ a: {} });
  await stopAndPark();
  put("session", { id: "s", phase: "stopped", startedAt: now, lastTurnAt: now, turnActive: false, savedAt: now, marks: {}, tries: 0, reason: "idle" });
  expect(await ledger.openSession("a")).toMatchObject({ ok: true, phase: "starting" });
  expect(parked()).toMatchObject([{ state: "parked", wanted: true }]);
  expect(await ledger.parking.afterRestore(now + 1)).toBe(true);
  expect(parked()).toMatchObject([{ state: "restored" }]);
  expect([...parks.home.keys()].sort()).toEqual([...PATHS].sort());
});

test("止まっているときの「開く」で、起動が戻せなかったら、起動の後の「開く」が理由を返す。R2 の物と控えは残す", async () => {
  world({ a: {} });
  await stopAndPark();
  const object = parked()[0].object;
  put("session", { id: "s", phase: "stopped", startedAt: now, lastTurnAt: now, turnActive: false, savedAt: now, marks: {}, tries: 0, reason: "idle" });
  r2.missing = true;
  expect(await ledger.openSession("a")).toMatchObject({ ok: true, phase: "starting" });
  expect(await ledger.parking.afterRestore(now + 1)).toBe(true);
  expect([parked()[0].state, codeOf(parked()[0].error!), parked()[0].wanted]).toEqual(["parked", "parked_missing", undefined]);
  put("session", { id: "s2", phase: "running", startedAt: now, lastTurnAt: now, turnActive: false, savedAt: now, marks: {}, tries: 0 });
  expect(await ledger.openSession("a")).toMatchObject({ ok: false, error: { code: "parked_missing", args: { repo: "octo/app" } } });
  expect([[...parks.home.keys()], r2.objects.has(object), parked()[0].state]).toEqual([[], true, "parked"]);
  const h = await ledger.history({ repo: null, state: null, q: null, limit: 100 });
  expect(h.sessions.find((s) => s.threadId === "a")?.parked).toEqual({ error: { code: "parked_missing", args: { repo: "octo/app" } } });
});

test("分けて置いた repo の worktree を「片付けた」と書かない。戻した後は、今までどおり片付けの対象になる", async () => {
  const merged = { pr: { number: 1, url: "u", state: "merged" as const } };
  world({ a: { row: { worktreePath: "/home/node/.t3/worktrees/app/a", pullRequests: [{ repository: "octo/app", number: 1, url: "u", state: "merged" }] } } });
  await ledger.syncSessions();
  put("sess:a", { ...row("a"), ...merged, worktreePath: "/home/node/.t3/worktrees/app/a" });
  await ledger.parkIdle("s");
  expect(parked()).toMatchObject([{ state: "parked" }]);
  pruned.reply = { "/home/node/.t3/worktrees/app/a": { removed: false, reason: "missing" } };
  await ledger.pruneWorktrees();
  expect(pruned.calls).toEqual([]);
  expect(row("a").worktreeRemoved).toBeUndefined();
  await ledger.openSession("a");
  pruned.reply = {};
  await ledger.pruneWorktrees();
  expect(pruned.calls).toEqual(["prune /home/node/.t3/worktrees/app/a"]);
});

test("戻す予約の後で起こせなければ、変えた物があると返す", async () => {
  world({ a: {} });
  await stopAndPark();
  put("session", { ...(stored("session") as object), phase: "stopped" });
  put("usage", { month: "2026-12", ms: 1e12 });
  const r = await ledger.openSession("a");
  expect(r).toMatchObject({ ok: false, error: { code: "month_limit" }, changed: true });
  expect(parked()).toMatchObject([{ wanted: true }]);
});

test("apiOnly を変えた後で戻せなければ、変えた物があると返す", async () => {
  world({ a: {} });
  await stopAndPark();
  put("session", { ...(stored("session") as object), apiOnly: true });
  parks.fail.add("restore");
  const r = await ledger.openSession("a");
  expect(r).toMatchObject({ ok: false, error: { code: "parked_restore_failed" }, changed: true });
  expect((stored("session") as { apiOnly?: boolean }).apiOnly).toBe(false);
});
