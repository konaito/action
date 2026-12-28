// 決まった命令の run（docs/04 の「決まった命令の run」、#92）の受け付け、.action/tasks.json の検査、API で返す形、出力の伏せ方
import { expect, test } from "bun:test";
import { codeOf, render, type Code } from "../lib/messages";
import { runPage } from "../lib/run-page";
import { parseRunRequest, parseTasksFile, publicRun, runUrl, statusOf, taskOutput, type Run, type TaskSpec } from "../lib/runs";

const now = Date.UTC(2026, 11, 19, 1);
const report: TaskSpec = { command: ["uv", "run", "--frozen", "report.py"], cwd: ".", timeoutMinutes: 20, env: ["REPORT_TOKEN"], claude: true };
const file = (tasks: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({ tasks, ...extra });

test("{repo, task} を受ける。source は今と同じく任意で、repo を省けばトークンの既定の repo を使う", () => {
  expect(parseRunRequest({ repo: "octo/app", task: "report", source: "scheduler" }, null)).toEqual({ repo: "octo/app", task: "report", input: null, sha: null, source: "scheduler", model: null });
  expect(parseRunRequest({ task: "report" }, "octo/app")).toEqual({ repo: "octo/app", task: "report", input: null, sha: null, source: null, model: null });
  expect(codeOf((parseRunRequest({ task: "report" }, null) as { error: never }).error)).toBe("repo_required");
});

test("input は印字できる ASCII の1〜256字だけを受ける。断る応答に値を入れない。task の無い run では断る", () => {
  for (const input of ["x", " ", "$(id) `id` '\"\\", "~".repeat(256)]) expect(parseRunRequest({ repo: "octo/app", task: "report", input }, null)).toMatchObject({ input });
  for (const input of ["", "MARK\n", "MARK\u0000", "MARK\u007f", "MARKあ", "M".repeat(257), 1, null, ["MARK"], { MARK: 1 }]) {
    const r = parseRunRequest({ repo: "octo/app", task: "report", input }, null);
    expect("error" in r && codeOf(r.error)).toBe("input_invalid");
    expect(JSON.stringify(r)).not.toContain("MARK");
  }
  for (const b of [{ issue: 1 }, { pr: 2 }]) {
    const r = parseRunRequest({ repo: "octo/app", ...b, input: "MARK" }, null);
    expect("error" in r && codeOf(r.error)).toBe("unknown_field");
    expect(JSON.stringify(r)).not.toContain("MARK");
  }
});

test("sha は40桁の16進だけを受け、小文字にそろえる。task の無い run では断る", () => {
  expect(parseRunRequest({ repo: "octo/app", task: "report", sha: "AB".repeat(20) }, null)).toMatchObject({ sha: "ab".repeat(20) });
  for (const sha of ["", "abc1234", "g".repeat(40), "a".repeat(41), `${"a".repeat(40)}\n`, "../" + "a".repeat(37), 1, null]) {
    const r = parseRunRequest({ repo: "octo/app", task: "report", sha }, null);
    expect("error" in r && codeOf(r.error)).toBe("sha_invalid");
  }
  const r = parseRunRequest({ repo: "octo/app", issue: 1, sha: "a".repeat(40) }, null);
  expect("error" in r && codeOf(r.error)).toBe("unknown_field");
});

test("status は真偽値だけを受ける。書く値は run の状態から決め、中止と台の停止は error にする", () => {
  const plain = { command: ["make"], timeoutMinutes: 1 };
  expect(parseTasksFile(file({ a: { ...plain, status: true }, b: { ...plain, status: false } }), 30)).toMatchObject({ tasks: { a: { status: true } } });
  expect("error" in parseTasksFile(file({ a: { ...plain, status: "yes" } }), 30)).toBe(true);
  const of = (p: Partial<Run>) => statusOf(taskRun({ error: undefined, ...p })).state;
  expect([of({ state: "queued" }), of({ state: "starting" }), of({ state: "running" }), of({ state: "done" }), of({ state: "cancelled" })]).toEqual(["pending", "pending", "pending", "success", "error"]);
  expect((["exit", "timeout", "needs-env", "internal", "stopped"] as const).map((kind) => of({ state: "failed", error: { kind, message: "x" } }))).toEqual(["failure", "failure", "failure", "failure", "error"]);
  expect(statusOf(taskRun()).context).toBe("action/report");
});

test("失敗の status の文は、終了コードと、時間切れか命令の失敗かを書く。run の error の文は入れない（#139）", () => {
  const said = (p: Partial<Run>) => statusOf(taskRun(p)).description;
  const failed = (kind: NonNullable<Run["error"]>["kind"], code: Code, exitCode?: number | null) => said({ exitCode, error: { kind, message: { code, args: { reason: "MARK", names: "MARK", code: "MARK", minutes: "MARK" } } } });
  expect(failed("exit", "task_exit", 3)).toBe("The task failed with exit code 3");
  expect(failed("exit", "task_exit", null)).toBe("The task failed");
  expect(failed("timeout", "task_timeout", 143)).toBe(`The task was stopped at its time limit of ${report.timeoutMinutes} minutes (exit code 143)`);
  expect(failed("timeout", "task_timeout", null)).toBe(`The task was stopped at its time limit of ${report.timeoutMinutes} minutes`);
  expect(failed("timeout", "run_timeout")).toBe("The run reached its time limit before the task ended");
  expect(failed("timeout", "run_queue_timeout")).toBe("The task did not start before the queue time limit");
  expect(failed("internal", "task_spawn_failed", null)).toBe("The task could not be started (internal)");
  expect(failed("needs-env", "task_needs_env")).toBe("The task could not be started (needs-env)");
  expect(failed("stopped", "task_lost", null)).toBe("The task was stopped before it finished");
});

test("run の画面の URL は、https の公開先が分かるときだけ作る（#139）", () => {
  expect(runUrl("https://action.example.com", "r_abc123def")).toBe("https://action.example.com/action/runs/r_abc123def");
  for (const origin of [undefined, "", "http://action.example.com", "action.example.com", "https://action.example.com/x"]) expect(runUrl(origin, "r_abc123def")).toBeNull();
});

test("run の画面は、理由と出力の末尾を escape して出す。まだ終わっていなければそう書く（#139）", () => {
  const output = { tail: "<script>alert(1)</script>\n", bytes: 20_000, truncated: true };
  const failed = runPage(taskRun({ exitCode: 3, error: { kind: "exit", message: { code: "task_exit", args: { code: 3 } } } }), output, "en");
  expect(failed).toContain('data-state="failed"');
  expect(failed).toContain("Exited with code 3");
  expect(failed).not.toContain("<script");
  expect(failed).toContain("alert(1)");
  expect(failed).toContain("Only the last 16 KiB is kept");
  const running = runPage(taskRun({ state: "running", exitCode: undefined, error: undefined }), null, "ja");
  expect(running).toContain('data-state="running"');
  expect(running).not.toContain("<pre");
  expect(running).toContain("終わると出力が出ます");
  expect(runPage(taskRun(), { tail: "", bytes: 0, truncated: false }, "en")).toContain("There is no output");
});

test("isolated は真偽値だけを受け、env と一緒には使えない。書かない task の形は変わらない", () => {
  const plain = { command: ["make"], timeoutMinutes: 1 };
  expect(parseTasksFile(file({ a: { ...plain, isolated: true, claude: true }, b: { ...plain, isolated: false }, c: { ...plain, isolated: true, env: [] } }), 30)).toEqual({
    tasks: {
      a: { command: ["make"], cwd: ".", timeoutMinutes: 1, env: [], claude: true, isolated: true },
      b: { command: ["make"], cwd: ".", timeoutMinutes: 1, env: [], claude: false },
      c: { command: ["make"], cwd: ".", timeoutMinutes: 1, env: [], claude: false, isolated: true },
    },
  });
  for (const t of [{ ...plain, isolated: "yes" }, { ...plain, isolated: null }, { ...plain, isolated: true, env: ["REPORT_TOKEN"] }]) expect("error" in parseTasksFile(file({ t }), 30)).toBe(true);
});

test("task は issue、url、pr、text、new、model と一緒に使えず、unknown_field で断る", () => {
  for (const extra of [{ issue: 1 }, { url: "https://github.com/octo/app/issues/1" }, { pr: 2 }, { text: "x" }, { new: true }, { model: "claude-haiku-5-5" }]) {
    const r = parseRunRequest({ repo: "octo/app", task: "report", ...extra }, null);
    expect("error" in r && codeOf(r.error)).toBe("unknown_field");
    expect("error" in r && render(r.error, "en")).toContain(Object.keys(extra)[0]);
  }
});

test("task の名前の形が違えば、その名前の task は無いので task_not_found で断る", () => {
  for (const task of ["", "Report", "-report", "a".repeat(33), "re port", 1, null, ["report"]]) {
    const r = parseRunRequest({ repo: "octo/app", task }, null);
    expect("error" in r && codeOf(r.error)).toBe("task_not_found");
  }
  expect(parseRunRequest({ repo: "octo/app", task: "a".repeat(32) }, null)).toMatchObject({ task: "a".repeat(32) });
});

test("tasks.json の決まりに合う形を読む。cwd、env、claude を省いた値を補う", () => {
  expect(parseTasksFile(file({ report, plain: { command: ["make"], timeoutMinutes: 1 } }), 30)).toEqual({
    tasks: { report, plain: { command: ["make"], cwd: ".", timeoutMinutes: 1, env: [], claude: false } },
  });
  expect(parseTasksFile(file({}), 30)).toEqual({ tasks: {} });
});

test("tasks.json が決まりに合わなければ、どの task も使えない。理由を1つ返す", () => {
  const bad: [string, unknown][] = [
    ["not json", "{"],
    ["not an object", "[]"],
    ["unknown top key", file({ report }, { version: 1 })],
    ["tasks missing", "{}"],
    ["tasks not an object", file([report])],
    ["bad task name", file({ Report: report })],
    ["task not an object", file({ report: ["make"] })],
    ["unknown task key", file({ report: { ...report, shell: true } })],
    ["unknown key in another task", file({ report, other: { ...report, retries: 3 } })],
    ["command missing", file({ report: { ...report, command: undefined } })],
    ["command empty", file({ report: { ...report, command: [] } })],
    ["command too long", file({ report: { ...report, command: Array(33).fill("x") } })],
    ["command not strings", file({ report: { ...report, command: ["uv", 1] } })],
    ["command first empty", file({ report: { ...report, command: ["", "x"] } })],
    ["command NUL", file({ report: { ...report, command: ["uv", "a\u0000b"] } })],
    ["cwd absolute", file({ report: { ...report, cwd: "/etc" } })],
    ["cwd parent", file({ report: { ...report, cwd: "a/../.." } })],
    ["cwd parent only", file({ report: { ...report, cwd: ".." } })],
    ["cwd not string", file({ report: { ...report, cwd: 1 } })],
    ["timeout missing", file({ report: { ...report, timeoutMinutes: undefined } })],
    ["timeout zero", file({ report: { ...report, timeoutMinutes: 0 } })],
    ["timeout fraction", file({ report: { ...report, timeoutMinutes: 1.5 } })],
    ["timeout over the limit", file({ report: { ...report, timeoutMinutes: 31 } })],
    ["env not array", file({ report: { ...report, env: "REPORT_TOKEN" } })],
    ["env lower case", file({ report: { ...report, env: ["report_token"] } })],
    ["env reserved", file({ report: { ...report, env: ["PATH"] } })],
    ["env reserved prefix", file({ report: { ...report, env: ["GITHUB_TOKEN"] } })],
    ["claude not boolean", file({ report: { ...report, claude: "yes" } })],
    ["too large", file({ report: { ...report, command: ["x", "y".repeat(70_000)] } })],
  ];
  for (const [why, text] of bad) {
    const r = parseTasksFile(text as string, 30);
    expect([why, "error" in r && typeof r.error === "string" && r.error.length > 0]).toEqual([why, true]);
  }
});

const taskRun = (p: Partial<Run> = {}): Run => ({
  id: "r_abc123def", repo: "octo/app", issue: 0, title: "report", source: "scheduler", model: null, state: "failed", createdAt: now - 90_000, updatedAt: now, startedAt: now - 60_000, endedAt: now,
  branch: "", base: "main", turns: 1, answered: 0, nudged: 0, retries: 0, tokenId: "t_1", idempotencyKey: "runIdem:x", kind: "task", task: "report", commit: "a".repeat(40), spec: report, exitCode: 1,
  error: { kind: "exit", message: { code: "task_exit", args: { code: 1 } } }, ...p,
});

test("API が返す task の run は、取り決めの鍵だけを出す。命令の中身、トークンの id、冪等の鍵は出さない", () => {
  const shown = publicRun(taskRun(), "https://action.example.com", "ja");
  expect(Object.keys(shown).sort()).toEqual(["commit", "createdAt", "endedAt", "error", "exitCode", "id", "isolated", "kind", "repo", "sha", "source", "startedAt", "state", "task", "updatedAt", "waitUntil"].sort());
  expect(shown).toMatchObject({ kind: "task", task: "report", exitCode: 1, waitUntil: null, error: { kind: "exit", message: "終了コード 1 で終わりました", code: "task_exit" } });
  expect(publicRun(taskRun({ state: "done", exitCode: 0, error: undefined }), null, "en")).toMatchObject({ state: "done", exitCode: 0, error: null });
  expect(publicRun(taskRun({ state: "queued", startedAt: undefined, endedAt: undefined, exitCode: undefined, error: undefined }), null, "en")).toMatchObject({ startedAt: null, endedAt: null, exitCode: null, error: null });
});

test("API は isolated だけを出し、input があったことも値も出さない", () => {
  expect(publicRun(taskRun(), null, "en")).toMatchObject({ isolated: false });
  const shown = publicRun(taskRun({ spec: { ...report, env: [], isolated: true }, hasInput: true }), null, "en");
  expect(shown).toMatchObject({ isolated: true });
  expect(JSON.stringify(shown)).not.toContain("nput");
});

test("出力は lib/redact の形と渡した値を伏せてから、末尾16KiBに切る。境目をまたいだ値の後ろ半分も残さない", () => {
  const secret = "s3cr3t-value-0123456789";
  const out = taskOutput({ tail: `start ${secret} ghp_abcdefghijklmnop sk-ant-api03-xyz end`, bytes: 60 }, [secret, "short"]);
  expect(out.tail).toBe("start [redacted] ghp_… sk-ant-… end");
  expect(out).toMatchObject({ bytes: 60, truncated: false });
  const tail = `${secret}${"x".repeat(16 * 1024 - 5)}`;
  const cut = taskOutput({ tail, bytes: 200_000 }, [secret]);
  expect(new TextEncoder().encode(cut.tail).length).toBeLessThanOrEqual(16 * 1024);
  expect(cut.tail).not.toContain(secret.slice(-8));
  expect(cut).toMatchObject({ bytes: 200_000, truncated: true });
  const multi = taskOutput({ tail: "line [section]\nkey = value-of-config-line\n", bytes: 40 }, ["[section]\nkey = value-of-config-line"]);
  expect(multi.tail).not.toContain("value-of-config-line");
});
