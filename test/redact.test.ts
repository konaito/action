// lib/redact は、main の版が伏せた物を全部伏せる。名前を残す扱いは MCP の答えの名前の項目だけで、test/mcp-guard.test.ts が確かめる
import { expect, test } from "bun:test";
import { redact } from "../lib/redact";
import { taskOutput } from "../lib/runs";
import { hideValues } from "../lib/transcript";

const MAIN = (s: string) => s.replace(/(sk-ant-|github_pat_|gh[a-z]_)[A-Za-z0-9_-]+/g, "$1…");
const HEADS = ["ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_", "sk-ant-"];
const BEFORE = ["", " ", "x", "\x1b[32m", "\\n", "%3D", "flight_", "https://x:"];
const BODIES = ["a", "ab1cD", "a".repeat(35), "A1b2".repeat(9), "A1b2".repeat(10)];
const AFTER = ["", " end", "\x1b[0m", ".txt", "@github.com"];

const JWT = ["eyJ" + "h".repeat(20), "eyJ" + "p".repeat(40), "S".repeat(43)];
const INSTALLATION = `ghs_1234567_${JWT.join(".")}`;
const leaks = (out: string) => ["1234567", ...JWT.map((part) => part.slice(3, 15))].filter((part) => out.includes(part));
const ways: [string, (s: string) => string][] = [
  ["redact", redact],
  ["taskOutput", (s) => taskOutput({ tail: s, bytes: s.length }, []).tail],
  ["hideValues", (s) => hideValues(s) as string],
];

test("main が伏せる入力は、切れた token も、英字や色指定や符号化の直後も、同じに伏せる", () => {
  const inputs = BEFORE.flatMap((before) => HEADS.flatMap((head) => BODIES.flatMap((body) => AFTER.map((after) => before + head + body + after))));
  for (const [name, hide] of ways) expect([name, inputs.filter((s) => hide(s) !== MAIN(s))]).toEqual([name, []]);
});

test("ghs_<app id>_<JWT> は、前に何があっても token の全体を伏せる", () => {
  for (const before of BEFORE) {
    for (const [name, hide] of ways) expect([name, before, leaks(hide(`${before}${INSTALLATION} end`))]).toEqual([name, before, []]);
  }
  expect(redact(`t=${INSTALLATION}\nnext`)).toBe("t=ghs_…\nnext");
});

test("切れた JWT と、ほかの gh?_ の続きに入った JWT も残さない", () => {
  expect(redact(`x${INSTALLATION.slice(0, -60)}`)).toBe("xghs_…");
  expect(leaks(redact(`flight_${INSTALLATION}`))).toEqual([]);
  expect(leaks(redact(`weighs_app.${INSTALLATION}`))).toEqual([]);
  expect(leaks(redact(`ghs_Iv23liAbC_${JWT.join(".")}`))).toEqual([]);
});

test("JWT でない ghs_ の後ろの . より先は残す", () => {
  expect(redact("weighs_app.py")).toBe("weighs_….py");
});

test("長い繰り返しでも、すぐに終わる", () => {
  const long = "ghs_eyJ".repeat(50_000);
  const from = performance.now();
  redact(long);
  redact(`${long}.${long}`);
  expect(performance.now() - from).toBeLessThan(1000);
});
