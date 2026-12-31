import { expect, test } from "bun:test";
import { root } from "./files";

test("run の出力を読む道具は本人の接続だけが使え、値を伏せ、信用できない文として返す（test/isolated/mcp-run-output-flow.ts）", async () => {
  const p = Bun.spawn([process.execPath, "test", "./test/isolated/mcp-run-output-flow.ts"], { cwd: root, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  expect(code, `${out}\n${err}`).toBe(0);
}, 60_000);
