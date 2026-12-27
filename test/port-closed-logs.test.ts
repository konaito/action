import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { root } from "./files";

const at = Date.UTC(2026, 0, 2, 3, 4, 5);
const line = (message: string, offset = 0) => ({ timestamp: at + offset, $metadata: { message } });
const total = (count: number, buckets: [string, number][]) => ({ calculations: [{ aggregates: [{ count }], series: buckets.map(([time, value]) => ({ time, data: value ? [{ value }] : [] })) }] });
const CLOSED = "Container port connection closed unexpectedly";

/** 偽の cf は、問い合わせの名前（queryId の末尾）ごとに決めた答えを返し、受けた本文を残す */
function count(answers: Record<string, unknown>, days?: string) {
  const dir = mkdtempSync(join(tmpdir(), "action-port-closed-logs-"));
  const cf = join(dir, "cf");
  for (const [name, body] of Object.entries(answers)) writeFileSync(join(dir, `${name}.json`), JSON.stringify(body));
  writeFileSync(cf, `#!/bin/sh\nprintf '%s\\n' "$5" >> "${dir}/bodies"\nname=$(printf '%s' "$5" | sed -n 's/.*"queryId":"action-port-closed-\\([a-z]*\\)".*/\\1/p')\ncat "${dir}/$name.json"\n`);
  chmodSync(cf, 0o755);
  const r = Bun.spawnSync(["bash", join(root, "scripts/port-closed-logs.sh"), ...(days ? [days] : [])], { env: { ...process.env, CF: cf, AC_URL: "http://action.invalid" } });
  const bodies = () => readFileSync(join(dir, "bodies"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { queryId: string; view: string; limit: number; timeframe: { from: number; to: number }; parameters: { needle?: { value: string }; filters: { value: string }[] } });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString(), bodies };
}
const events = (...lines: unknown[]) => ({ events: { events: lines } });
const quiet = { lines: total(120, [["2026-01-01 00:00:00", 0], ["2026-01-01 12:00:00", 70], ["2026-01-02 00:00:00", 50]]), closed: events(), retried: events(), relay: events(), history: events(), control: events(line("GET https://action.example.com/action/api/status")) };

test("port-closed-logs.sh は、落ちた行が無ければ0で終わり、残っている期間と対照の数を出す", () => {
  const r = count(quiet);
  expect(r.err).toBe("");
  expect([r.code, JSON.parse(r.out)]).toEqual([0, { from: expect.any(String), to: expect.any(String), lines: 120, oldest: "2026-01-01 12:00:00", newest: "2026-01-02 00:00:00", closed: 0, retried: 0, relay: 0, history: 0, control: 1, first: [] }]);
  const bodies = r.bodies();
  expect(bodies.map((b) => [b.queryId.replace("action-port-closed-", ""), b.view, b.parameters.needle?.value ?? null])).toEqual([
    ["lines", "calculations", null],
    ["closed", "events", CLOSED],
    ["retried", "events", `retry: ${CLOSED}`],
    ["relay", "events", "relay:"],
    ["history", "events", "history-sync-failed"],
    ["control", "events", "api/status"],
  ]);
  expect(bodies.map((b) => b.limit)).toEqual([1000, 1000, 1000, 1000, 1000, 5]);
  expect(bodies.every((b) => b.parameters.filters[0].value.length > 0 && b.timeframe.to - b.timeframe.from === 7 * 86_400_000)).toBe(true);
});

test("port-closed-logs.sh は、落ちた行が1件でもあれば4で終わり、古い順に時刻と文の頭を出す", () => {
  const r = count({ ...quiet, closed: events(line(`relay: ${CLOSED}.`, 60_000), line(`relay retry: ${CLOSED}.`)), retried: events(line(`relay retry: ${CLOSED}.`)), relay: events(line(`relay: ${CLOSED}.`, 60_000)) }, "2");
  expect([r.code, JSON.parse(r.out)]).toMatchObject([4, { closed: 2, retried: 1, relay: 1, first: [{ at: "2026-01-02T03:04:05Z", text: `relay retry: ${CLOSED}.` }, { at: "2026-01-02T03:05:05Z", text: `relay: ${CLOSED}.` }] }]);
  expect(r.bodies().every((b) => b.timeframe.to - b.timeframe.from === 2 * 86_400_000)).toBe(true);
});

test("port-closed-logs.sh は、検索が動いていない回と、切り捨てられたかもしれない回を、0件と読まない", () => {
  const dead = count({ ...quiet, control: events() });
  expect([dead.code, JSON.parse(dead.out).control]).toEqual([1, 0]);
  expect(dead.err).toContain("control");
  const full = count({ ...quiet, closed: events(...Array.from({ length: 1000 }, () => line(CLOSED))) });
  expect([full.code, full.out]).toEqual([1, ""]);
  const busy = count({ ...quiet, control: events(...Array.from({ length: 5 }, () => line("GET https://action.example.com/action/api/status"))) });
  expect([busy.code, JSON.parse(busy.out).control]).toEqual([0, 5]);
  const broken = count({ ...quiet, closed: { errors: [{ message: "timeout" }] } });
  expect([broken.code, broken.out]).toEqual([1, ""]);
  const noTotal = count({ ...quiet, lines: {} });
  expect([noTotal.code, noTotal.out]).toEqual([1, ""]);
});
