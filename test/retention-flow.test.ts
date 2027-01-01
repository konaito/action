import { expect, test } from "bun:test";
import { root } from "./files";

test("使わなくなった run の台の退避を、控えと R2 の両方から消す流れを通す（test/isolated/retention-flow.ts）", async () => {
  const p = Bun.spawn([process.execPath, "test", "./test/isolated/retention-flow.ts"], { cwd: root, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  expect(code, `${out}\n${err}`).toBe(0);
}, 60_000);
