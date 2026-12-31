// MCP の設定の道具（lib/mcp-tools/settings.ts）を、本物の台帳の Durable Object（偽のストレージ、コンテナ、GitHub）の上で呼ぶ
import { beforeEach, expect, test } from "bun:test";
import { api, boxOf, idle, logs, phaseOf, put, reset, stored, until } from "./cluster";
import { answers, byToken, call, makeToken, PERSON, refusal, tools, value } from "./mcp-world";
import { msg } from "../../lib/messages";
import { DEFAULT_MODEL, MODEL_CHOICES } from "../../lib/runs";

const OTHER = "claude-haiku-5-5";

beforeEach(async () => {
  await reset();
  answers.length = 0;
});

const chosen = () => stored<string>("defaultModel");
const audit = async () => (await value("list_audit_log", {})).entries;

test("状態は画面と同じ値で、鍵とトークンは有無と時刻だけ。コンテナは起こさない", async () => {
  expect(await value("get_setup_state", {})).toEqual({
    claude: null,
    github: [{ owner: null, kind: "pat", savedAt: 1, isDefault: true }],
    model: { saved: null, effective: DEFAULT_MODEL, fallback: DEFAULT_MODEL, choices: [...MODEL_CHOICES] },
    repo: null,
    backup: null,
    restoreFallback: null,
  });

  await api.setKey({ kind: "api-key", value: "sk-ant-api03-" + "MARKS".repeat(8) });
  put("backups", [{ object: "workspaces/main/MARK-object", keyBox: "MARK-box", size: 12, at: 5, live: false }]);
  put("restoreFallback", { at: 7, from: 6, skipped: 1, error: msg("backups_broken") });
  put("repoJob", { name: "octo/app", state: "failed", at: 3, tries: 2, container: "l_MARK", error: msg("repo_open_interrupted") });

  const s = await value("get_setup_state", {});
  expect(s.claude).toEqual({ kind: "api-key", savedAt: expect.any(Number) });
  expect(s.backup).toEqual({ at: 5, size: 12 });
  expect(s.restoreFallback).toEqual({ at: 7, from: 6, skipped: 1, error: expect.any(String) });
  expect(s.repo).toEqual({ name: "octo/app", state: "failed", at: 3, error: expect.any(String) });
  const ja = (await call("get_setup_state", {}, { person: true, headers: { "accept-language": "ja" } })).result.structuredContent;
  expect(ja.repo.error).not.toBe(s.repo.error);

  expect(JSON.stringify({ answers, logs })).not.toContain("MARK");
  expect(JSON.stringify(answers)).not.toContain("ghp_");
  expect(phaseOf("main")).toBe("none");
  expect(await audit()).toEqual([]);
});

test("既定のモデルを変えて戻し、画面と同じ検査で断り、変えた回だけを記録する", async () => {
  expect(await value("set_default_model", { model: ` ${OTHER} ` })).toEqual({ model: { saved: OTHER, effective: OTHER, fallback: DEFAULT_MODEL, choices: [...MODEL_CHOICES] } });
  expect(chosen()).toBe(OTHER);
  expect((await value("get_setup_state", {})).model.saved).toBe(OTHER);

  for (const model of ["Claude Opus", "x".repeat(65), "sk-ant-api03-" + "marks".repeat(8)]) expect((await refusal("set_default_model", { model })).code).toBe("model_invalid");
  expect((await call("set_default_model", {})).result.isError).toBe(true);
  expect(chosen()).toBe(OTHER);
  expect(JSON.stringify({ answers, logs })).not.toContain("marks");

  expect((await value("set_default_model", { model: null })).model).toMatchObject({ saved: null, effective: DEFAULT_MODEL });
  expect(chosen()).toBeUndefined();
  await value("set_default_model", { model: OTHER });
  expect((await value("set_default_model", { model: "" })).model.saved).toBeNull();

  const entry = { at: expect.any(Number), tool: "set_default_model", name: "defaultModel", via: "oauth", client: "claude-code/9.9" };
  expect(await audit()).toEqual([entry, entry, entry, entry]);
});

test("動いているコンテナには、画面で選んだときと同じく、その場で入る。止まっていれば起こさない", async () => {
  const applied = () => JSON.stringify(boxOf("main").home.t3Defaults ?? []);
  await value("set_default_model", { model: OTHER });
  expect(phaseOf("main")).toBe("none");
  expect(applied()).not.toContain(OTHER);
  await value("set_default_model", { model: null });

  await api.start();
  await until("main running", () => phaseOf("main") === "running");
  await value("set_default_model", { model: OTHER });
  await idle();
  expect(phaseOf("main")).toBe("running");
  expect(applied()).toContain(OTHER);
});

test("API トークンの接続には道具が出ず、呼んでも変わらない", async () => {
  const token = byToken(await makeToken());
  const names = (await tools(token)).map((t) => t.name);
  for (const name of ["get_setup_state", "set_default_model"]) {
    expect(names).not.toContain(name);
    expect((await tools(PERSON)).map((t) => t.name)).toContain(name);
    const r = await call(name, { model: OTHER }, token);
    expect(r.error?.message ?? r.result?.content?.[0]?.text).toContain("not found");
  }
  expect(chosen()).toBeUndefined();
});
