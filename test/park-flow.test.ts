import { expect, test } from "bun:test";
import { root } from "./files";

test("動いていない repo を分けて置く流れを、Durable Object を通して流す（test/isolated/park-flow.ts）", async () => {
  const p = Bun.spawn([process.execPath, "test", "./test/isolated/park-flow.ts"], { cwd: root, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  expect(code, `${out}\n${err}`).toBe(0);
}, 30_000);
