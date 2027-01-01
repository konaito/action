import { beforeEach, expect, test } from "bun:test";
import type { Run } from "../../lib/runs";
import { api, bucket, clock, cut, endTurn, failing, github, idle, logs, MIN, node, pass, phaseOf, place, post, put, redeploy, reset, run, stored, threadOf, until } from "./cluster";

const DAY = 24 * 60 * MIN;
const state = (id: string) => run(id).state;
const running = (id: string) => until(`${id} running`, () => state(id) === "running");
const units = () => Object.keys(stored<Record<string, unknown>>("boxes") ?? {});
const stopped = (box: string) => until(`${box} stopped`, () => phaseOf(`container:${box}`) === "stopped" && !units().includes(box));
const objects = (box: string) => [...bucket.keys()].filter((k) => k.startsWith(`workspaces/${box}/`));
const record = (box: string) => stored<unknown[]>("backups", `container:${box}`);
const mark = (box: string) => stored<{ state: string }>(`runBackup:${box}`)?.state;
const envOf = (box: string) => Object.entries(stored<Record<string, string>>("environments")!).find(([, c]) => c === box)![0];
const trigger = async () => {
  await node("main").unitClosed!("run-trigger", "none", 0, "idle");
  await idle();
};
/** 次の回を待たせる間隔を過ぎてから、探させる */
const sweep = async () => {
  await pass(61 * MIN);
  await trigger();
};
async function finished(pr?: number): Promise<Run> {
  const r = await post();
  await running(r.id);
  if (pr) github.pulls.push({ number: pr, branch: run(r.id).branch });
  endTurn(threadOf(run(r.id)));
  if (!pr) endTurn(threadOf(run(r.id)), { status: "failed", failure: "boom" });
  await until(`${r.id} ended`, () => !["queued", "starting", "running"].includes(state(r.id)));
  await stopped(r.container!);
  return run(r.id);
}
const prRun = (pr: number, fresh: boolean) => api.createRun({ repo: "octo/app", pr, text: "テストを足して", new: fresh, source: null, model: null }, "t_1", null);
const REMOVED = { status: 409, error: { code: "run_backup_removed" } };
/** run の記録を持たない、止まった台と退避 */
function forgotten(id: string) {
  const object = `workspaces/${id}/${new Date(clock()).toISOString()}.bin`;
  place(object);
  put("container", id, `container:${id}`);
  put("backups", [{ object, keyBox: "k", size: 1, at: clock(), live: false }], `container:${id}`);
}

beforeEach(() => reset({ MAX_CONTAINERS: "2", MAX_CONTAINER_HOURS_PER_MONTH: "400" }));

test("日数を過ぎた run の台は、控えと R2 の両方から消える。ほかの台の退避と、退避でないものは残る", async () => {
  const old = await finished(34);
  const others = ["main", "chat-a", "agy-a", "iso-a", "settings"].map((id) => {
    forgotten(id);
    return objects(id)[0]!;
  });
  for (const key of ["workspaces/main/parked/a.bin", "claude-config/a.bin", "transcripts/a/b.json"]) place(key);
  await pass(13 * DAY);
  await trigger();
  expect(objects(old.container!).length).toBeGreaterThan(0);
  await pass(2 * DAY);
  await trigger();
  expect([objects(old.container!), record(old.container!), mark(old.container!)]).toEqual([[], [], "removed"]);
  expect(stored<string[]>("removingBackups", `container:${old.container}`)).toBeUndefined();
  for (const key of [...others, "workspaces/main/parked/a.bin", "claude-config/a.bin", "transcripts/a/b.json"]) expect(bucket.has(key), key).toBe(true);
  for (const id of ["main", "chat-a", "agy-a", "iso-a", "settings"]) expect(record(id)).toHaveLength(1);
});

test("run の台でない台は、頼まれても退避を消さない", async () => {
  for (const id of ["agy-a", "chat-a", "settings"]) {
    forgotten(id);
    await expect(node(`container:${id}`).unitRemoveBackups!(clock() + DAY)).rejects.toThrow("not a run unit");
    expect([objects(id).length, record(id)!.length]).toEqual([1, 1]);
  }
});

test("控えに無い取り残しと、別の台の名前の控えは消さない", async () => {
  forgotten("run-a");
  forgotten("run-b");
  const foreign = objects("run-b")[0]!;
  const own = record("run-a") as object[];
  put("backups", [...own, { object: foreign, keyBox: "k", size: 1, at: clock(), live: false, broken: true }], "container:run-a");
  place("workspaces/run-a/orphan.bin");
  put("runBackup:run-b", { state: "kept", until: clock() + 100 * DAY });
  await pass(15 * DAY);
  await trigger();
  expect(objects("run-a")).toEqual(["workspaces/run-a/orphan.bin"]);
  expect(bucket.has(foreign)).toBe(true);
});

test("期間は最後の保存から数える。人が開いて止めた台は延びる", async () => {
  const old = await finished(34);
  await pass(10 * DAY);
  expect(await api.startEnvironment(envOf(old.container!))).toMatchObject({ ok: true });
  await until("opened", () => phaseOf(`container:${old.container}`) === "running");
  await stopped(old.container!);
  await pass(10 * DAY);
  await trigger();
  expect(objects(old.container!).length).toBeGreaterThan(0);
  expect(mark(old.container!)).toBeUndefined();
  await pass(5 * DAY);
  await trigger();
  expect(objects(old.container!)).toEqual([]);
});

test("R2 の時刻が古くても、台の控えが新しければ残し、起こせる", async () => {
  const old = await finished(34);
  await pass(15 * DAY);
  const list = record(old.container!) as { at: number }[];
  put("backups", list.map((b) => ({ ...b, at: clock() })), `container:${old.container}`);
  await trigger();
  expect([objects(old.container!).length > 0, mark(old.container!)]).toEqual([true, "kept"]);
  expect(await api.startEnvironment(envOf(old.container!))).toMatchObject({ ok: true });
});

test("動いている台と、続きが並んでいる台の退避は消さない", async () => {
  const old = await finished(34);
  const opened = await finished(35);
  await pass(15 * DAY);
  await api.start();
  await until("main running", () => phaseOf("main") === "running");
  await idle();
  put("runBackupSweptAt", clock());
  expect(await api.startEnvironment(envOf(opened.container!))).toMatchObject({ ok: true });
  await until("opened", () => phaseOf(`container:${opened.container}`) === "running");
  const next = await prRun(34, false);
  expect(next).toMatchObject({ status: 202, run: { state: "queued", container: old.container } });
  put("runBackupSweptAt", 0);
  await trigger();
  expect([objects(old.container!).length > 0, objects(opened.container!).length > 0]).toEqual([true, true]);
  expect([mark(old.container!), mark(opened.container!)]).toEqual([undefined, undefined]);
});

test("R2 から消せなければ、台は起こさず、次の回に残りを消す", async () => {
  const old = await finished(34);
  failing.delete = true;
  await pass(15 * DAY);
  await trigger();
  expect([objects(old.container!).length > 0, record(old.container!), mark(old.container!)]).toEqual([true, [], "removing"]);
  expect(await api.startEnvironment(envOf(old.container!))).toMatchObject({ ok: false, error: { code: "run_backup_removed" } });
  failing.delete = false;
  await sweep();
  expect([objects(old.container!), mark(old.container!)]).toEqual([[], "removed"]);
  expect(stored<string[]>("removingBackups", `container:${old.container}`)).toBeUndefined();
});

test("台に届かなければ控えも中身も残り、次の回に消す", async () => {
  const old = await finished(34);
  cut.add(`container:${old.container}.unitRemoveBackups`);
  await pass(15 * DAY);
  await trigger();
  expect([objects(old.container!).length > 0, (record(old.container!) ?? []).length > 0, mark(old.container!)]).toEqual([true, true, "removing"]);
  cut.clear();
  await sweep();
  expect([objects(old.container!), mark(old.container!)]).toEqual([[], "removed"]);
});

test("run の記録を忘れた台も消える。1回は10台までで、1時間は次を探さず、alarm は足さない", async () => {
  for (let i = 0; i < 25; i++) forgotten(`run-${String(i).padStart(2, "0")}`);
  await pass(15 * DAY);
  const left = () => [...bucket.keys()].filter((k) => k.startsWith("workspaces/run-")).length;
  await trigger();
  expect(left()).toBe(15);
  await pass(30 * MIN);
  await trigger();
  expect(left()).toBe(15);
  await sweep();
  expect(left()).toBe(5);
  await sweep();
  expect(left()).toBe(0);
  const alarms = [...Array(25).keys()].map((i) => stored("alarm", `container:run-${String(i).padStart(2, "0")}`));
  expect(alarms.every((a) => a === undefined)).toBe(true);
});

test("main の見回りでも消える", async () => {
  forgotten("run-a");
  await pass(15 * DAY);
  await api.start();
  await until("removed", () => mark("run-a") === "removed");
});

test("RUN_BACKUP_DAYS で残す日数を変える", async () => {
  redeploy({ RUN_BACKUP_DAYS: "30" });
  forgotten("run-a");
  await pass(29 * DAY);
  await trigger();
  expect(objects("run-a")).toHaveLength(1);
  await pass(2 * DAY);
  await trigger();
  expect(objects("run-a")).toEqual([]);
});

test("消した台への続きと、開く操作は、理由を返して空の台を起こさない。new: true は PR のブランチから新しく始める", async () => {
  const old = await finished(34);
  const noPr = await finished();
  await pass(15 * DAY);
  await trigger();
  expect([mark(old.container!), mark(noPr.container!)]).toEqual(["removed", "removed"]);
  expect(await prRun(34, false)).toMatchObject(REMOVED);
  expect(await api.sendMessage(old.id, "続き", "t_1", null)).toMatchObject(REMOVED);
  expect(await api.sendMessage(noPr.id, "続き", "t_1", null)).toMatchObject(REMOVED);
  expect(await api.startEnvironment(envOf(old.container!))).toMatchObject({ ok: false, error: { code: "run_backup_removed" } });
  expect(await (api as unknown as { openSession(t: string): Promise<unknown> }).openSession(old.threadId!)).toMatchObject({ ok: false, error: { code: "run_backup_removed" } });
  expect([units(), logs.some((l) => l.includes("run-queued") && l.includes(old.repo) && l.includes("follow-up"))]).toEqual([[], false]);
  const again = await prRun(34, true);
  expect(again).toMatchObject({ status: 202, run: { kind: "pr" } });
  expect(again.run!.container).not.toBe(old.container);
  await running(again.run!.id);
});
