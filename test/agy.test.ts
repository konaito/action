// 定時の run で agy を使う task の指定と、持ち主の許可（docs/09）
import { expect, test } from "bun:test";
import { agyAllowed, agyRepos, agyUnitId, isAgyUnit } from "../lib/agy";
import { isIsolatedUnit, isUnitId } from "../lib/fleet";
import { parseTasksFile } from "../lib/runs";
import { parseSettings, voidConfig } from "../lib/settings";

const task = (extra: object) => JSON.stringify({ tasks: { check: { command: ["action-agy", "-p", "hi"], timeoutMinutes: 5, ...extra } } });

test("agy は true か false だけで、isolated と一緒に使えない。指定の無い task は形が変わらない", () => {
  expect(parseTasksFile(task({ agy: true }), 30)).toMatchObject({ tasks: { check: { agy: true } } });
  for (const plain of [task({}), task({ agy: false })]) expect(Object.keys((parseTasksFile(plain, 30) as { tasks: { check: object } }).tasks.check)).not.toContain("agy");
  expect(parseTasksFile(task({ agy: "yes" }), 30)).toEqual({ error: "agy of check must be true or false" });
  expect(parseTasksFile(task({ agy: true, isolated: true }), 30)).toMatchObject({ error: expect.stringContaining("cannot be used with isolated") });
});

test("許可は repo と task の組で、repo の名前の大文字と小文字は区別しない。空なら何も許さない", () => {
  const env = { AGY_TASKS: "Octo/App:check,octo/app:post" };
  expect([agyAllowed(env, "octo/app", "check"), agyAllowed(env, "OCTO/APP", "post")]).toEqual([true, true]);
  expect([agyAllowed(env, "octo/app", "other"), agyAllowed(env, "octo/else", "check"), agyAllowed({}, "octo/app", "check"), agyAllowed({ AGY_TASKS: "" }, "octo/app", "check")]).toEqual([false, false, false, false]);
  expect(agyRepos(env)).toEqual(["octo/app"]);
});

test("台の id は repo ごとに1つで、台の名前の形に収まり、隔離した台と重ならない", async () => {
  const id = await agyUnitId("octo/app");
  expect(await agyUnitId("Octo/App")).toBe(id);
  expect(await agyUnitId("octo/else")).not.toBe(id);
  expect([isUnitId(id), isAgyUnit(id), isIsolatedUnit(id), isAgyUnit("run-abc"), isAgyUnit("main")]).toEqual([true, true, false, false, false]);
});

test("action.config.json の agy.tasks は owner/repo:task の並びだけを受け、Worker の変数にする", () => {
  const s = parseSettings({ name: "action", agy: { tasks: ["octo/app:check"] } });
  expect(voidConfig(s).worker?.vars?.AGY_TASKS).toBe("octo/app:check");
  expect(voidConfig(parseSettings({ name: "action" })).worker?.vars?.AGY_TASKS).toBe("");
  for (const tasks of [["octo/app"], ["octo/app:*"], ["*:check"], ["octo/app:a,octo/else:b"], "octo/app:check"]) expect(() => parseSettings({ name: "action", agy: { tasks } })).toThrow("agy.tasks");
  expect(() => parseSettings({ name: "action", agy: { tasks: [], all: true } })).toThrow('unknown key "agy.all"');
});
