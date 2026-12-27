// 決まった命令の run を、移す前の道（製品の名前が Yonabe だったときの道）にだけファイルがある repo で頼む（#113）
import { expect, test } from "bun:test";
import { api, boxOf, github, reset, run, until } from "./cluster";

const OLD = ".yonabe/tasks.json";
const file = (argv: string[]) => JSON.stringify({ tasks: { report: { command: argv, timeoutMinutes: 5 } } });
const ask = (task: string) => api.createRun({ repo: "octo/app", task, source: "scheduler" }, "t_1", null);

test("古い道にだけファイルがあれば、新しい道にファイルが無いと断り、run を積まない", async () => {
  await reset({ MAX_CONTAINERS: "3" });
  github.files[OLD] = file(["echo", "old"]);
  const r = await ask("report");
  expect(r).toMatchObject({ status: 400, error: { code: "task_invalid", args: { file: ".action/tasks.json", reason: "the file does not exist" } } });
  expect(r.run).toBeUndefined();
});

test("両方にあれば、新しい道のファイルの命令を走らせる", async () => {
  await reset({ MAX_CONTAINERS: "3" });
  github.files[OLD] = file(["echo", "old"]);
  github.tasksFile = file(["echo", "new"]);
  const r = await ask("report");
  expect(r.status).toBe(202);
  const id = r.run!.id;
  await until("the command starts", () => run(id).state === "running" && boxOf(run(id).container ?? "main").tasks[id] !== undefined);
  expect(boxOf(run(id).container ?? "main").tasks[id]!.launch.argv).toEqual(["echo", "new"]);
});
