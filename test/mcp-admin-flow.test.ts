import { expect, test } from "bun:test";
import { root } from "./files";

test("MCP の管理の道具は本人の接続だけが使え、値を残さない（test/isolated/mcp-admin-flow.ts）", async () => {
  const p = Bun.spawn([process.execPath, "test", "./test/isolated/mcp-admin-flow.ts"], { cwd: root, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  expect(code, `${out}\n${err}`).toBe(0);
}, 60_000);
