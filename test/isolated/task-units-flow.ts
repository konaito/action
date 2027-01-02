// 決まった命令の run（#92）を、台帳と run の台の Durable Object、偽の container/task.mjs、偽の GitHub の上で通す
import { expect, test } from "bun:test";
import { CLAUDE_PURPOSE } from "../../lib/claude-auth";
import { seal } from "../../lib/crypto";
import { CLAUDE_PLACEHOLDER } from "../../lib/egress";
import { msg } from "../../lib/messages";
import { api, boxOf, clock, cut, endTask, endTurn, everyStore, github, logs, MIN, pass, post, put, reset, run, stored, threadOf, until, type Task } from "./cluster";

const SECRET_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
const VALUE = "MARK-s3cr3t-0123456789";
const REPORT = { command: ["python3", "report.py", "--quiet"], cwd: "jobs", timeoutMinutes: 10, env: ["REPORT_TOKEN"] };
const FILE = JSON.stringify({ tasks: { report: REPORT, plain: { command: ["true"], timeoutMinutes: 5 }, ai: { command: ["claude", "-p", "hi"], timeoutMinutes: 5, claude: true } } });
const ask = (task: string, key: string | null = null) => api.createRun({ repo: "octo/app", task, source: "scheduler" }, "t_1", key);

async function setup(vars: Record<string, string> = { MAX_CONTAINERS: "3" }, file: string | null = FILE) {
  await reset(vars);
  github.tasksFile = file;
  expect(await api.setRepoEnv("octo/app", "REPORT_TOKEN", VALUE)).toMatchObject({ ok: true });
}
const taskOf = (id: string): Task | undefined => boxOf(run(id).container ?? "main").tasks[id];
async function accepted(task: string) {
  const r = await ask(task);
  expect(r.status).toBe(202);
  return r.run!.id;
}
async function launched(id: string) {
  await until("the command starts", () => run(id).state === "running" && taskOf(id) !== undefined);
  return taskOf(id)!;
}
const ended = (id: string) => until("the run ends", () => ["done", "failed", "cancelled"].includes(run(id).state), 30 * MIN);
const runIds = () => stored<string[]>("runIds") ?? [];

test("受けたときの commit の命令を専用の台で走らせ、終了コード0で done にする。スレッドを作らず、issue に書かない", async () => {
  await setup();
  const r = await ask("report");
  expect(r.status).toBe(202);
  expect(r.run).toMatchObject({ kind: "task", task: "report", commit: "a".repeat(40), issue: 0, source: "scheduler", container: expect.stringMatching(/^run-/) });
  expect(github.reads).toEqual(["a".repeat(40)]);
  expect(stored(`unitRepo:${run(r.run!.id).container}`)).toEqual({ repo: "octo/app" });
  github.head = "b".repeat(40);
  const id = r.run!.id;
  const t = await launched(id);
  expect(t.launch).toEqual({ repo: "/home/node/work/octo/app", commit: "a".repeat(40), cwd: "jobs", argv: ["python3", "report.py", "--quiet"], timeoutSec: 600, env: { REPORT_TOKEN: VALUE }, redact: ["REPORT_TOKEN"] });
  expect(boxOf(run(id).container!).log).not.toContain("t3 thread start");
  endTask(t, { exitCode: 0, tail: `sent with ${VALUE}\n` });
  await ended(id);
  expect(run(id)).toMatchObject({ state: "done", exitCode: 0 });
  expect(run(id).error).toBeUndefined();
  expect(await api.runOutput(id, "t_1")).toEqual({ tail: "sent with [redacted]\n", bytes: t.bytes, truncated: false });
  expect(taskOf(id)).toBeUndefined();
  expect(github.comments).toEqual([]);
});

test("0以外の終了コードは failed（exit）にし、終了コードを残す。issue には書かない", async () => {
  await setup();
  const id = await accepted("report");
  endTask(await launched(id), { exitCode: 3, tail: "Traceback\n" });
  await ended(id);
  expect(run(id)).toMatchObject({ state: "failed", exitCode: 3, error: { kind: "exit", message: msg("task_exit", { code: 3 }) } });
  expect((await api.runOutput(id, "t_1"))?.tail).toBe("Traceback\n");
  expect(github.comments).toEqual([]);
});

test("repo の環境変数が足りなければ、命令を走らせずに needs-env で終える。足りない名前は画面に出し、値を保存しても続きは並べない", async () => {
  await reset({ MAX_CONTAINERS: "3" });
  github.tasksFile = FILE;
  const id = await accepted("report");
  await ended(id);
  expect(run(id)).toMatchObject({ state: "failed", envNeeded: ["REPORT_TOKEN"], error: { kind: "needs-env", message: msg("task_needs_env", { names: "REPORT_TOKEN" }) } });
  expect(Object.values(boxOf(run(id).container!).tasks)).toEqual([]);
  expect(Object.keys(stored<{ need: Record<string, unknown> }>("env:octo/app")!.need)).toEqual(["REPORT_TOKEN"]);
  expect(await api.setRepoEnv("octo/app", "REPORT_TOKEN", VALUE)).toMatchObject({ ok: true, continued: 0 });
  expect(runIds()).toEqual([id]);
  expect(github.comments).toEqual([]);
});

test("Claude の利用上限の間も、Claude を使わない task は受けて走らせる。claude が true の task と issue の run は断る", async () => {
  await setup();
  put("claudeHold", { until: clock() + 60 * MIN, message: msg("unknown_reason") });
  for (const r of [await ask("ai"), await api.createRun({ repo: "octo/app", issue: 7, source: null, model: null }, "t_1", null)]) expect([r.status, r.error?.code]).toEqual([429, "claude_limit_hold"]);
  const id = await accepted("report");
  endTask(await launched(id));
  await ended(id);
  expect(run(id).state).toBe("done");
});

test("Claude の利用上限で待つ間は、並んでいる claude が true の task を始めず、後に並んだ Claude を使わない task を先に走らせる", async () => {
  await setup({ MAX_CONTAINERS: "2" });
  const first = await post();
  await until("the first run runs", () => run(first.id).state === "running");
  const ai = await accepted("ai");
  const plain = await accepted("report");
  put("claudeHold", { until: clock() + 60 * MIN, message: msg("unknown_reason") });
  github.pulls.push({ number: 1, branch: run(first.id).branch });
  endTurn(threadOf(run(first.id)));
  const t = await launched(plain);
  expect(run(ai).state).toBe("queued");
  endTask(t);
  await ended(plain);
  await pass(30 * MIN);
  expect(run(ai).state).toBe("queued");
  await pass(31 * MIN);
  const a = await launched(ai);
  expect(a.launch.env).toEqual({ NODE_EXTRA_CA_CERTS: "/etc/cloudflare/certs/cloudflare-containers-ca.crt" });
});

test("issue の run が Claude の利用上限に当たると、まだ始めていない claude が true の task も終える。Claude を使わない task は残して走らせる", async () => {
  await setup({ MAX_CONTAINERS: "2" });
  const a = await post();
  await until("the issue run runs", () => run(a.id).state === "running");
  const ai = await accepted("ai");
  const plain = await accepted("report");
  endTurn(threadOf(run(a.id)), { status: "failed", failure: "You've hit your limit" });
  await until("the issue run fails", () => run(a.id).state === "failed");
  expect(run(ai)).toMatchObject({ state: "failed", error: { message: { code: "claude_limit_previous" } } });
  endTask(await launched(plain));
  await ended(plain);
  expect(run(plain).state).toBe("done");
});

test("claude が true の task には、預けた鍵の種類の目印だけを渡し、値は渡さない", async () => {
  await setup();
  const key = "sk-ant-oat01-" + "D".repeat(40);
  put("apiKey", { box: await seal(key, SECRET_KEY, CLAUDE_PURPOSE["setup-token"]), savedAt: 1, kind: "setup-token" });
  const t = await launched(await accepted("ai"));
  expect(t.launch.env).toMatchObject({ CLAUDE_CODE_OAUTH_TOKEN: CLAUDE_PLACEHOLDER["setup-token"], DISABLE_TELEMETRY: "1" });
  expect(t.launch.redact).toEqual([]);
  expect(JSON.stringify(t.launch)).not.toContain(key);
});

test("同じ repo の同じ task が動いている間は 409 で、その run を返す。ほかの task は受ける", async () => {
  await setup();
  const id = await accepted("report");
  const again = await ask("report");
  expect([again.status, again.error?.code, again.run?.id]).toEqual([409, "run_exists", id]);
  expect(again.error).toEqual(msg("run_exists", { target: msg("run_target_task", { repo: "octo/app", task: "report" }), run: id }));
  expect((await ask("plain")).status).toBe(202);
  endTask(await launched(id));
  await ended(id);
  expect((await ask("report")).status).toBe(202);
});

test("tasks.json が無い、決まりに合わない、名前が無いときは 400 で、何も並べない", async () => {
  await setup(undefined, null);
  expect(await ask("report")).toMatchObject({ status: 400, error: { code: "task_invalid" } });
  github.tasksFile = JSON.stringify({ tasks: { report: { ...REPORT, cwd: "../x" } } });
  expect(await ask("report")).toMatchObject({ status: 400, error: { code: "task_invalid" } });
  github.tasksFile = FILE;
  expect(await ask("nightly")).toMatchObject({ status: 400, error: { code: "task_not_found" } });
  expect(runIds()).toEqual([]);
});

test("時間の上限は task.mjs が止める。止めた記録は timeout で、終わりを読めないまま2分を過ぎても台帳が止めて timeout にする", async () => {
  await setup();
  const id = await accepted("report");
  endTask(await launched(id), { exitCode: 143, timedOut: true });
  await ended(id);
  expect(run(id)).toMatchObject({ state: "failed", exitCode: 143, error: { kind: "timeout", message: msg("task_timeout", { minutes: 10 }) } });

  const stuck = await accepted("report");
  const slow = await launched(stuck);
  slow.startedAt = clock() + 2 * MIN;
  await pass(13 * MIN);
  expect(run(stuck).state).toBe("running");
  await ended(stuck);
  expect(run(stuck)).toMatchObject({ state: "failed", exitCode: null, error: { kind: "timeout" } });
  expect(clock() - slow.startedAt).toBeGreaterThanOrEqual(12 * MIN);
  expect(clock() - slow.startedAt).toBeLessThan(14 * MIN);
  expect(taskOf(stuck)).toBeUndefined();
});

test("命令を始められなかったときと、状態が消えたときは failed にする", async () => {
  await setup();
  const id = await accepted("report");
  endTask(await launched(id), { exitCode: null, spawnError: `spawn python3 ENOENT ${VALUE}` });
  await ended(id);
  expect(run(id)).toMatchObject({ state: "failed", exitCode: null, error: { kind: "internal", message: msg("task_spawn_failed", { reason: "spawn python3 ENOENT [redacted]" }) } });

  const lost = await accepted("report");
  await launched(lost);
  delete boxOf(run(lost).container!).tasks[lost];
  await ended(lost);
  expect(run(lost)).toMatchObject({ state: "failed", error: { kind: "stopped", message: msg("task_lost") } });

  const gone = await accepted("report");
  endTask(await launched(gone), { exitCode: null, lost: true, tail: "half\n" });
  await ended(gone);
  expect(run(gone)).toMatchObject({ state: "failed", exitCode: null, error: { kind: "stopped", message: msg("task_lost") } });
  expect((await api.runOutput(gone, "t_1"))?.tail).toBe("half\n");
});

test("repo を開けなければ、命令を走らせずに failed にする。issue には書かない", async () => {
  await setup();
  const id = await accepted("report");
  boxOf(run(id).container!).fail.add("github.mjs open: clone failed (exit 128): repository not found");
  await ended(id);
  expect(run(id)).toMatchObject({ state: "failed", error: { kind: "internal", message: { code: "run_start_failed" } } });
  expect(Object.values(boxOf(run(id).container!).tasks)).toEqual([]);
  expect(github.comments).toEqual([]);
});

test("命令と環境変数が1つの環境変数に入らない大きさなら、走らせずに failed にする", async () => {
  const command = Array.from({ length: 15 }, () => "x".repeat(4_000));
  await setup(undefined, JSON.stringify({ tasks: { big: { command, timeoutMinutes: 5, env: ["BIG_ONE", "BIG_TWO"] } } }));
  for (const name of ["BIG_ONE", "BIG_TWO"]) expect(await api.setRepoEnv("octo/app", name, "y".repeat(32_000))).toMatchObject({ ok: true });
  const id = await accepted("big");
  await ended(id);
  expect(run(id)).toMatchObject({ state: "failed", error: { kind: "internal", message: msg("task_too_large", { kib: 120 }) } });
  expect(Object.values(boxOf(run(id).container!).tasks)).toEqual([]);
});

test("中止すると、台の命令を組ごと止めて作業場所を消す", async () => {
  await setup();
  const id = await accepted("report");
  await launched(id);
  expect(await api.cancelRun(id, "t_1")).toMatchObject({ ok: true, run: { state: "cancelled" } });
  expect(taskOf(id)).toBeUndefined();
  expect(await api.runOutput(id, "t_1")).toBeNull();
});

test("命令を始めた後に台帳への知らせが届かなくても、やり直しで命令を2回走らせない", async () => {
  await setup();
  for (const op of ["started", "failed"]) cut.add(`main.unitRun:${op}`);
  const id = await accepted("report");
  const box = () => boxOf(run(id).container!);
  await until("the command is started", () => box().tasks[id] !== undefined);
  await pass(2 * MIN);
  expect(run(id).state).toBe("starting");
  cut.clear();
  await until("the run is running", () => run(id).state === "running", 20 * MIN);
  expect(box().log.filter((l) => l === "task.mjs start")).toHaveLength(2);
  expect(Object.keys(box().tasks)).toEqual([id]);
});

test("値は、出力の末尾を伏せたもののほか、run の記録、ログ、ほかの保存に出ない", async () => {
  await setup();
  const id = await accepted("report");
  endTask(await launched(id), { exitCode: 1, tail: `token=${VALUE}\n` });
  await ended(id);
  expect((await api.runOutput(id, "t_1"))!.tail).toBe("token=[redacted]\n");
  expect(JSON.stringify({ stores: everyStore(), logs })).not.toContain("MARK");
});

// ---- 失敗の記録（#161）

const failedLines = (id: string) => logs.filter((l) => l.startsWith('{"workspace":"run-failed"')).map((l) => JSON.parse(l)).filter((l) => l.run === id);

test("run-failed の記録に task 名と終了コードと失敗の種類を出し、出力と input と環境変数の値は出さない。終了コードが無ければ項目を出さない", async () => {
  await setup({ MAX_CONTAINERS: "3" });
  const base = (run: string) => ({ workspace: "run-failed", run, task: "report" });
  for (const [how, expected] of [
    [{ exitCode: 3 }, { kind: "exit", exitCode: 3 }],
    [{ exitCode: 143, timedOut: true }, { kind: "timeout", exitCode: 143 }],
    [{ exitCode: null, spawnError: `spawn MARKOUT ENOENT ${VALUE}` }, { kind: "internal" }],
  ] as const) {
    const id = (await api.createRun({ repo: "octo/app", task: "report", input: "MARK-input", source: null }, "t_1", null)).run!.id;
    endTask(await launched(id), { ...how, tail: `MARKOUT ${VALUE}\n` });
    await ended(id);
    expect(failedLines(id)).toStrictEqual([{ ...base(id), ...expected }]);
  }
  expect(logs.join("\n")).not.toContain("MARK");
});

test("隔離した run の run-failed にも、task 名と終了コードだけを足す", async () => {
  await setup({ MAX_CONTAINERS: "3" }, CHECK);
  const id = (await judge(SHA, "check", INPUT)).run!.id;
  endTask(await launched(id), { exitCode: 2, tail: `MARKOUT ${INPUT}\n` });
  await ended(id);
  expect(failedLines(id)).toStrictEqual([{ workspace: "run-failed", run: id, kind: "exit", task: "check", exitCode: 2 }]);
  expect(logs.join("\n")).not.toContain("MARK");
});

test("task でない run の run-failed には、task 名も終了コードも出さない", async () => {
  await setup();
  const { id } = await post();
  await until("the issue run runs", () => run(id).state === "running");
  endTurn(threadOf(run(id)), { status: "failed", failure: "You've hit your limit" });
  await until("the issue run fails", () => run(id).state === "failed");
  expect(failedLines(id)).toStrictEqual([{ workspace: "run-failed", run: id, kind: "limit" }]);
});

// ---- 呼び手が1回だけ渡す input（#135）

const INPUT = "MARK-input-$(id)-0123";
const send = (input: string | null, key: string | null = null, task = "plain") => api.createRun({ repo: "octo/app", task, input, source: null }, "t_1", key);

test("input は ACTION_TASK_INPUT で命令に渡し、引数には入れない。出力から伏せ、終わると包みを消し、記録とログに値を残さない", async () => {
  await setup();
  const r = await send(INPUT);
  const id = r.run!.id;
  expect(stored(`runIn:${id}`)).toBeString();
  const t = await launched(id);
  expect(t.launch).toMatchObject({ argv: ["true"], env: { ACTION_TASK_INPUT: INPUT }, redact: ["ACTION_TASK_INPUT"] });
  expect(JSON.stringify({ r, stores: everyStore(), logs })).not.toContain("MARK");
  endTask(t, { exitCode: 1, tail: `got ${INPUT}\n` });
  await ended(id);
  expect((await api.runOutput(id, "t_1"))!.tail).toBe("got [redacted]\n");
  expect(stored(`runIn:${id}`)).toBeUndefined();
  expect(JSON.stringify({ stores: everyStore(), logs })).not.toContain("MARK");
});

test("input の無い run には ACTION_TASK_INPUT を渡さない。前の版の Worker が input を省いて呼んでも同じに扱う", async () => {
  await setup();
  expect((await launched((await send(null)).run!.id)).launch).toMatchObject({ env: {}, redact: [] });
  const old = await ask("plain");
  expect([old.status, old.error?.code]).toEqual([409, "run_exists"]);
  expect((await launched(await accepted("report"))).launch.env).toEqual({ REPORT_TOKEN: VALUE });
});

test("同じ task でも input が違えば別の仕事として受け、同じなら 409 でその run を返す。応答に値を入れない", async () => {
  await setup({ MAX_CONTAINERS: "4" });
  const [none, a, b] = [await send(null), await send("MARK-a"), await send("MARK-b")];
  expect([none.status, a.status, b.status]).toEqual([202, 202, 202]);
  for (const [again, first] of [[await send(null), none], [await send("MARK-a"), a], [await send("MARK-b"), b]]) {
    expect([again.status, again.error?.code, again.run?.id]).toEqual([409, "run_exists", first.run!.id]);
    expect(JSON.stringify(again)).not.toContain("MARK");
  }
  endTask(await launched(a.run!.id));
  await ended(a.run!.id);
  expect((await send("MARK-a")).status).toBe(202);
});

test("同じ input を同時に送っても、受けるのは1件だけ。同じ Idempotency-Key なら input が違っても前の run を返す", async () => {
  await setup({ MAX_CONTAINERS: "4" });
  const same = await Promise.all([send("MARK-a"), send("MARK-a"), send("MARK-a")]);
  expect(same.map((r) => r.status).sort()).toEqual([202, 409, 409]);
  const keyed = await Promise.all([send("MARK-k", "k1"), send("MARK-k", "k1")]);
  expect(keyed.map((r) => r.status).sort()).toEqual([200, 202]);
  expect(await send("MARK-z", "k1")).toMatchObject({ status: 200, run: { id: keyed[0].run!.id } });
});

test("input の包みを読めなければ、値の無いまま走らせずに failed にする。中止と、始められなかった命令でも値を残さない", async () => {
  await setup({ MAX_CONTAINERS: "2" });
  const first = (await send(INPUT)).run!.id;
  await launched(first);
  const lost = (await send("MARK-lost")).run!.id;
  put(`runIn:${lost}`, "AAAA");
  await api.cancelRun(first, "t_1");
  expect(stored(`runIn:${first}`)).toBeUndefined();
  await ended(lost);
  expect(run(lost)).toMatchObject({ state: "failed", error: { kind: "internal", message: msg("task_input_missing") } });
  expect(taskOf(lost)).toBeUndefined();

  const spawn = (await send(INPUT)).run!.id;
  endTask(await launched(spawn), { exitCode: null, spawnError: `spawn true ENOENT ${INPUT}` });
  await ended(spawn);
  expect(run(spawn).error?.message).toEqual(msg("task_spawn_failed", { reason: "spawn true ENOENT [redacted]" }));
  expect(JSON.stringify({ stores: everyStore(), logs })).not.toContain("MARK");
});

// ---- 結果を commit に書く（#135）

const SHA = "c".repeat(40);
const CHECK = JSON.stringify({ tasks: { check: { command: ["true"], timeoutMinutes: 5, status: true, isolated: true }, quiet: { command: ["true"], timeoutMinutes: 5 } } });
const judge = (sha: string | null = SHA, task = "check", input: string | null = null) => api.createRun({ repo: "octo/app", task, input, sha, source: null }, "t_1", null);
const written = () => github.statuses.map((s) => s.state);
const statusOfRun = (id: string) => (api as unknown as { runCommitStatus(id: string, t: string): Promise<unknown> }).runCommitStatus(id, "t_1");

test("sha を渡すと、run の repo のその commit に pending と結果を書く。名前は task から決め、命令の出力は入れない", async () => {
  await setup({ MAX_CONTAINERS: "3" }, CHECK);
  const id = (await judge()).run!.id;
  const t = await launched(id);
  expect(t.launch).toMatchObject({ env: { ACTION_TASK_SHA: SHA }, redact: [] });
  expect(written()).toEqual(["pending"]);
  endTask(t, { exitCode: 0, tail: "MARKOUT\n" });
  await ended(id);
  await pass(MIN);
  expect(github.statuses).toEqual([
    { repo: "octo/app", sha: SHA, state: "pending", context: "action/check", description: "The task is waiting or running" },
    { repo: "octo/app", sha: SHA, state: "success", context: "action/check", description: "The task succeeded" },
  ]);
  expect(await statusOfRun(id)).toEqual({ state: "success", error: null });
  expect(stored("statusDue")).toBeUndefined();
});

test("0以外の終了コードは failure、中止と台の停止は error を書く", async () => {
  await setup({ MAX_CONTAINERS: "3" }, CHECK);
  const bad = (await judge()).run!.id;
  endTask(await launched(bad), { exitCode: 1 });
  await ended(bad);
  await pass(MIN);
  const cancelled = (await judge()).run!.id;
  await launched(cancelled);
  await api.cancelRun(cancelled, "t_1");
  await pass(MIN);
  const stopped = (await judge()).run!.id;
  await launched(stopped);
  await api.stop();
  await ended(stopped);
  await pass(MIN);
  expect(written()).toEqual(["pending", "failure", "pending", "error", "pending", "error"]);
});

test("公開先の URL が分かれば、run の画面へのリンクを全部の status に付ける。失敗の文に出力と input を入れない（#139）", async () => {
  await setup({ MAX_CONTAINERS: "3", PUBLIC_ORIGIN: "https://action.example.com" }, CHECK);
  const bad = (await judge(SHA, "check", INPUT)).run!.id;
  endTask(await launched(bad), { exitCode: 3, tail: `MARKOUT ${INPUT}\n` });
  await ended(bad);
  await pass(MIN);
  const slow = (await judge()).run!.id;
  endTask(await launched(slow), { exitCode: 143, timedOut: true, tail: "MARKOUT\n" });
  await ended(slow);
  await pass(MIN);
  const unstarted = (await judge(SHA, "check", INPUT)).run!.id;
  endTask(await launched(unstarted), { exitCode: null, spawnError: `spawn MARKOUT ENOENT ${INPUT}` });
  await ended(unstarted);
  await pass(MIN);
  const link = (id: string) => `https://action.example.com/action/runs/${id}`;
  expect(github.statuses.map((s) => [s.state, s.description, s.target_url])).toEqual([
    ["pending", "The task is waiting or running", link(bad)],
    ["failure", "The task failed with exit code 3", link(bad)],
    ["pending", "The task is waiting or running", link(slow)],
    ["failure", "The task was stopped at its time limit of 5 minutes (exit code 143)", link(slow)],
    ["pending", "The task is waiting or running", link(unstarted)],
    ["failure", "The task could not be started (internal)", link(unstarted)],
  ]);
  expect(JSON.stringify(github.statuses)).not.toContain("MARK");
});

test("status を宣言していない task では、sha を命令に渡すだけで何も書かない。sha の無い run でも書かない", async () => {
  await setup({ MAX_CONTAINERS: "4" }, CHECK);
  const id = (await judge(SHA, "quiet")).run!.id;
  const t = await launched(id);
  expect(t.launch.env).toEqual({ ACTION_TASK_SHA: SHA });
  const none = (await judge(null)).run!.id;
  expect((await launched(none)).launch.env).toEqual({});
  for (const i of [id, none]) {
    endTask(taskOf(i)!);
    await ended(i);
    expect(await statusOfRun(i)).toBeNull();
  }
  await pass(5 * MIN);
  expect(github.statuses).toEqual([]);
});

test("書けなくても run の成否は変えず、理由を残す。つながらない失敗だけを後で書き直し、断られたものは繰り返さない", async () => {
  await setup({ MAX_CONTAINERS: "3" }, CHECK);
  github.statusFails.push(403, 502);
  const id = (await judge()).run!.id;
  const t = await launched(id);
  expect(await statusOfRun(id)).toEqual({ state: null, error: msg("github_forbidden") });
  expect(stored("statusDue")).toBeUndefined();
  endTask(t);
  await ended(id);
  expect(run(id).state).toBe("done");
  await until("the status is written", () => written().includes("success"));
  expect(written()).toEqual(["success"]);
  expect(await statusOfRun(id)).toEqual({ state: "success", error: null });

  github.statusFails.push(...Array(50).fill(422));
  const denied = (await judge()).run!.id;
  endTask(await launched(denied));
  await ended(denied);
  await pass(10 * MIN);
  expect(run(denied).state).toBe("done");
  expect(github.statusFails).toHaveLength(48);
  expect(await statusOfRun(denied)).toMatchObject({ state: null });
});

test("つながらないままなら、決めた回数で書くのをやめる", async () => {
  await setup({ MAX_CONTAINERS: "3" }, CHECK);
  github.statusFails.push(...Array(50).fill(0));
  for (let i = 0; i < 6; i++) {
    const id = (await judge()).run!.id;
    endTask(await launched(id));
    await ended(id);
    await pass(5 * MIN);
  }
  const due = stored<{ tries: number }[]>("statusDue") ?? [];
  expect(due.every((d) => d.tries < 5)).toBe(true);
  expect(due.length).toBeLessThan(5);
});

test("同じ task と input でも sha が違えば別の仕事として受け、同じなら 409 にする", async () => {
  await setup({ MAX_CONTAINERS: "4" }, CHECK);
  const first = await judge(SHA, "check", "7");
  expect((await judge("d".repeat(40), "check", "7")).status).toBe(202);
  expect((await judge(null, "check", "7")).status).toBe(202);
  expect(await judge(SHA, "check", "7")).toMatchObject({ status: 409, run: { id: first.run!.id } });
});
