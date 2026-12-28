import { expect, test } from "bun:test";
import { root } from "./files";

test("隔離した run の台が GitHub に書けず、秘密に届かず、使い回されないことを通す（test/isolated/isolated-units-flow.ts）", async () => {
  const p = Bun.spawn([process.execPath, "test", "./test/isolated/isolated-units-flow.ts"], { cwd: root, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  expect(code, `${out}\n${err}`).toBe(0);
}, 60_000);
