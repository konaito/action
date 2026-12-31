// コンテナの道具を、本物の台帳の Durable Object（偽のストレージ、コンテナ、GitHub）の上で呼ぶ
import { beforeEach, expect, test } from "bun:test";
import { api, boxOf, clock, MIN, pass, phaseOf, post, put, reset, run, stored, until } from "./cluster";
import { answers, byToken, call, HOST, makeToken, refusal, tools, trace, value } from "./mcp-world";
import { publicMetrics } from "../../lib/mcp-tools/containers";
import { LIMIT_KEYS } from "../../lib/limits";

const READING = ["list_containers", "get_container", "get_container_metrics", "get_container_settings"];
const STARTING = ["start_container"];
const RISKY = ["stop_containers", "set_container_settings", "reset_container_settings"];
const ALL = [...READING, ...STARTING, ...RISKY];

beforeEach(async () => {
  await reset({ MAX_CONTAINERS: "3" });
});

const ledger = api as unknown as Record<"setLimits" | "lowerLimits", (patch: Record<string, number>) => Promise<unknown>>;
const audit = async () => (await value("list_audit_log", {})).entries.map((e: any) => [e.tool, e.name]);
const envOf = (id: string) => boxOf(id).home.environment;
const mainUp = async () => {
  await value("start_container", {});
  await until("main running", () => phaseOf("main") === "running");
};
const unitsDown = () => until("everything stopped", () => stored("boxes") === undefined && ["none", "stopped"].includes(phaseOf("main")));
async function stoppedUnit() {
  const r = await post();
  await until("the run starts", () => run(r.id).state === "running");
  const unit = run(r.id).container!;
  await api.stop();
  await unitsDown();
  return { unit, id: r.id };
}

test("本人の接続にだけ出て、注釈が働きに合っている。API トークンの接続は呼んでも断る", async () => {
  const mine = (await tools({ person: true })).filter((t) => ALL.includes(t.name));
  expect(mine.map((t) => [t.name, t.annotations?.readOnlyHint, t.annotations?.destructiveHint]).sort()).toEqual(
    [...READING.map((n) => [n, true, false]), ...STARTING.map((n) => [n, false, false]), ...RISKY.map((n) => [n, false, true])].sort(),
  );
  const token = byToken(await makeToken());
  expect((await tools(token)).map((t) => t.name).filter((n) => ALL.includes(n))).toEqual([]);
  for (const name of ALL) {
    const r = await call(name, {}, token);
    expect(r.error?.message ?? r.result?.content?.[0]?.text).toContain("not found");
  }
  expect(phaseOf("main")).toBe("none");
});

test("起動と停止を記録し、断った回は記録しない。読むだけの道具は起こさない", async () => {
  expect((await value("list_containers", {})).main).toMatchObject({ phase: "stopped", environmentId: null, lastError: null });
  expect((await refusal("get_container_metrics", {})).code).toBe("not_running");
  expect((await refusal("stop_containers", {})).code).toBe("not_running");
  expect([boxOf("main").boots, await audit()]).toEqual([0, []]);

  expect(await value("start_container", {})).toEqual({ accepted: true });
  await until("main running", () => phaseOf("main") === "running");
  const { main } = await value("list_containers", {});
  expect(main).toMatchObject({ phase: "running", environmentId: envOf("main") });
  expect(main.bootMs.ready).toEqual(expect.any(Number));
  expect(await value("stop_containers", {})).toEqual({ accepted: true });
  await unitsDown();
  expect((await value("list_containers", {})).main).toMatchObject({ phase: "stopped", reason: "user" });
  expect(await audit()).toEqual([["stop_containers", "all"], ["start_container", "main"]]);
});

test("動かせないときの起動は、理由を返して記録しない", async () => {
  await reset({ AGENT_CLOUD_DISABLED: "1" });
  expect((await refusal("start_container", {})).code).toBe("disabled");
  expect(await audit()).toEqual([]);
});

test("止まった台は一覧の environmentId で読み、起こす。一覧と読み取りは台を起こさない", async () => {
  const { unit } = await stoppedUnit();
  const boots = boxOf(unit).boots;
  const list = await value("list_containers", {});
  expect(list).toMatchObject({ total: 1, others: [{ container: unit, environmentId: envOf(unit), repo: "octo/app", active: false }] });
  expect(await value("get_container", { environmentId: envOf(unit) })).toMatchObject({ phase: "stopped" });
  expect(boxOf(unit).boots).toBe(boots);

  const env = envOf(unit);
  expect(await value("start_container", { environmentId: env })).toEqual({ accepted: true });
  await until("the unit runs", () => phaseOf(`container:${unit}`) === "running");
  expect(await value("get_container", { environmentId: envOf(unit) })).toMatchObject({ phase: "running" });
  expect((await value("list_containers", {})).others[0]).toMatchObject({ active: true });
  expect(await audit()).toEqual([["start_container", env]]);
});

test("知らない environmentId と、形の違う値は断る。渡した値は答えにも記録にも写さない", async () => {
  for (const environmentId of [envOf("nobody"), "MARK-not-an-id"]) {
    expect((await refusal("get_container", { environmentId })).code).toBe("environment_not_found");
    expect((await refusal("start_container", { environmentId })).code).toBe("environment_not_found");
  }
  expect(await audit()).toEqual([]);
  expect(trace()).not.toContain("MARK");
});

test("同時の台数の上限に当たる起動は、理由を返して記録しない", async () => {
  await reset({ MAX_CONTAINERS: "2" });
  const { unit } = await stoppedUnit();
  await mainUp();
  const other = await post();
  await until("the other run starts", () => run(other.id).state === "running");
  const before = await audit();
  expect((await refusal("start_container", { environmentId: envOf(unit) })).code).toBe("container_limit");
  expect(await audit()).toEqual(before);
});

test("停止は、動いている run を失敗にする", async () => {
  const r = await post();
  await until("the run starts", () => run(r.id).state === "running");
  await value("stop_containers", {});
  await unitsDown();
  await until("the run ends", () => run(r.id).state === "failed");
});

test("動いているコンテナが無くても、順番待ちの run を失敗にした停止は記録する", async () => {
  await reset({ MAX_CONTAINERS: "2" });
  const first = await post();
  await until("the run starts", () => run(first.id).state === "running");
  const waiting = await post();
  put("claudeHold", { until: clock() + 60 * MIN, message: { code: "claude_limit_previous", args: { reason: "limit" } } });
  await api.cancelRun(first.id, "t_1");
  await until("the run container stops", () => stored("boxes") === undefined, 10 * MIN);
  expect([run(waiting.id).state, phaseOf("main")]).toEqual(["queued", "none"]);
  expect((await refusal("stop_containers", {})).code).toBe("not_running");
  expect(run(waiting.id).state).toBe("failed");
  expect(await audit()).toEqual([["stop_containers", "queued-runs"]]);
});

test("起動に失敗したときのコマンドの出力は、code のある文の引数に入っていても返さない", async () => {
  boxOf("main").fail.add("start-t3: MARK-stderr from /opt/somewhere");
  await value("start_container", {});
  await until("the boot fails", () => phaseOf("main") === "stopped");
  const { main } = await value("list_containers", {});
  expect(main.lastError).toEqual({ code: "boot_failed", message: "Details are on the action page" });
  expect(JSON.stringify(answers)).not.toContain("MARK");
});

test("使用量は知っている数だけを返し、プロセス名の文字を絞る", async () => {
  await mainUp();
  expect(await value("get_container_metrics", {})).toMatchObject({ memCurrent: null, top: [], loadavg: [] });
  boxOf("main").fail.add("state.mjs metrics");
  expect((await refusal("get_container_metrics", {})).code).toBe("container_unreachable");
  expect(
    publicMetrics({
      memCurrent: 10, memTotal: "IGNORE", loadavg: "0.50 0.25 0.10 1/99 123", note: "IGNORE",
      top: [{ comm: "do it\n<now> please, all of it", rss: 5, cpu: 1.5, age: 2, argv: "IGNORE" }],
      turns: { active: 1, waiting: 0, envNeed: "IGNORE" },
    }),
  ).toEqual({
    memCurrent: 10, memPeak: null, memTotal: null, memAvailable: null, oomKill: null, cpus: null, uptime: null, rssTotal: null, claudes: null,
    loadavg: [0.5, 0.25, 0.1],
    top: [{ command: "do_it__now__ple", rss: 5, cpu: 1.5, age: 2 }],
    turns: { active: 1, waiting: 0, completed: null, failed: null, latestTurnAt: null },
  });
});

const refusedRaise = async (name: string, args: object) => {
  const before = await value("get_container_settings", {});
  const r = await refusal(name, args);
  expect([r.code, r.enterAt]).toEqual(["limit_raise_needs_owner", `${HOST}/action?enter=limits`]);
  expect(await value("get_container_settings", {})).toEqual(before);
  return r.error as string;
};

test("下げる変更と同じ値は通し、渡した項目だけを変え、変えた項目の名前だけを記録する", async () => {
  expect(await value("get_container_settings", {})).toMatchObject({ values: { idleMinutes: 15, monthlyHours: 40 }, saved: [] });
  await value("set_container_settings", { limits: { monthlyHours: 10 } });
  const two = await value("set_container_settings", { limits: { idleMinutes: 10 } });
  expect(two).toMatchObject({ values: { idleMinutes: 10, monthlyHours: 10 }, stops: null });
  expect(two.saved.sort()).toEqual(["idleMinutes", "monthlyHours"]);
  expect(await value("set_container_settings", { limits: { idleMinutes: 10, monthlyHours: 10, sessionHours: 6 } })).toMatchObject({ values: { idleMinutes: 10 } });
  expect(await audit()).toEqual([
    ["set_container_settings", "idleMinutes"],
    ["set_container_settings", "monthlyHours"],
  ]);
});

test("上げる変更は、項目ごとにどれも断り、画面の欄を開く URL を返して、何も記録しない", async () => {
  const up = { monthlyHours: 41, sessionHours: 6.5, idleMinutes: 16, apiIdleMinutes: 4, parallelRuns: 3, runMinutes: 31 };
  expect(Object.keys(up).sort()).toEqual([...LIMIT_KEYS].sort());
  for (const [k, v] of Object.entries(up)) expect(await refusedRaise("set_container_settings", { limits: { [k]: v } })).toContain(k);
  expect(await audit()).toEqual([]);
});

test("下げる項目と上げる項目が混ざった呼び出しは、全体を断る", async () => {
  expect(await refusedRaise("set_container_settings", { limits: { monthlyHours: 10, idleMinutes: 16 } })).toContain("idleMinutes");
  expect(await value("get_container_settings", {})).toMatchObject({ values: { monthlyHours: 40 }, saved: [] });
});

test("設定ファイルの値に戻すと上がる場合は、null でも reset でも断る。下がるか同じなら通す", async () => {
  await value("set_container_settings", { limits: { monthlyHours: 10 } });
  await refusedRaise("set_container_settings", { limits: { monthlyHours: null } });
  await refusedRaise("reset_container_settings", {});
  await ledger.setLimits({ monthlyHours: 100, idleMinutes: 30 });
  expect(await value("set_container_settings", { limits: { idleMinutes: null } })).toMatchObject({ values: { idleMinutes: 15, monthlyHours: 100 } });
  expect(await value("reset_container_settings", {})).toMatchObject({ values: { monthlyHours: 40 }, saved: [] });
  expect(await value("reset_container_settings", {})).toMatchObject({ saved: [] });
  expect((await audit()).slice(0, 2)).toEqual([
    ["reset_container_settings", "monthlyHours"],
    ["set_container_settings", "idleMinutes"],
  ]);
});

test("並べて呼んでも、画面の保存が間に入っても、読んだ後に下がった値より上げない", async () => {
  for (const [first, second] of [[5, 10], [10, 5]]) {
    await ledger.setLimits({});
    await Promise.all([first, second].map((idleMinutes) => call("set_container_settings", { limits: { idleMinutes } })));
    expect((await value("get_container_settings", {})).values.idleMinutes).toBe(5);
    await ledger.setLimits({});
    await Promise.all([ledger.lowerLimits({ idleMinutes: first }), ledger.lowerLimits({ idleMinutes: second })]);
    expect((await value("get_container_settings", {})).values.idleMinutes).toBe(5);
  }
  await ledger.setLimits({});
  await Promise.all([ledger.setLimits({ idleMinutes: 5 }), ledger.lowerLimits({ idleMinutes: 10 })]);
  expect((await value("get_container_settings", {})).values.idleMinutes).toBe(5);
  await ledger.setLimits({});
  await Promise.all([ledger.lowerLimits({ idleMinutes: 10 }), ledger.setLimits({ idleMinutes: 5 })]);
  expect((await value("get_container_settings", {})).values.idleMinutes).toBe(5);
});

test("範囲の外と知らない項目は、画面と同じ理由で断り、何も変えない", async () => {
  expect((await refusal("set_container_settings", { limits: { idleMinutes: 10, monthlyHours: 9999 } })).code).toBe("limit_out_of_range");
  expect((await refusal("set_container_settings", { limits: { idleMinutes: 1.5 } })).code).toBe("limit_out_of_range_integer");
  expect((await refusal("set_container_settings", { limits: { disabled: 0 } })).code).toBe("unknown_field");
  expect(await value("get_container_settings", {})).toMatchObject({ saved: [] });
  expect(await audit()).toEqual([]);
});

test("上限を下げて動いているコンテナが止まるときは、理由を返し、次の見回りで止まる", async () => {
  await mainUp();
  await pass(5 * MIN);
  expect(await value("set_container_settings", { limits: { idleMinutes: 1 } })).toMatchObject({ stops: "idle" });
  await until("main stops", () => phaseOf("main") === "stopped", 3 * MIN);
});
