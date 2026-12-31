import { expect, test } from "bun:test";
import { root } from "./files";

test("コンテナの道具は本人の接続だけが使え、画面と同じ関数を通り、変えた回を記録する（test/isolated/mcp-containers-flow.ts）", async () => {
  const p = Bun.spawn([process.execPath, "test", "./test/isolated/mcp-containers-flow.ts"], { cwd: root, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  expect(code, `${out}\n${err}`).toBe(0);
}, 60_000);
