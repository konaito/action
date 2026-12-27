// 3780番への通信が「Container port connection closed unexpectedly.」で落ちたときの中継（#2）。
// 読むだけの要求は1回だけ送り直し、本文のある要求と WebSocket は送り直さない
import { afterEach, beforeEach, expect, spyOn, test, type Mock } from "bun:test";
import { resendOnce } from "../lib/proxy";
import { relay, type RelayDeps } from "../lib/relay";

const ORIGIN = "https://action.example.com";
const CLOSED = "Container port connection closed unexpectedly.";

function setup(failures: string[]) {
  const sent: string[] = [];
  let suspected = 0;
  const left = [...failures];
  const container = {
    running: async () => true,
    fetch: async (_port: number, req: Request) => {
      sent.push(`${req.method} ${new URL(req.url).pathname}`);
      const failure = left.shift();
      if (failure) throw new Error(failure);
      return Response.json({ authenticated: true });
    },
  };
  const deps = {
    lang: "en",
    ledger: { relayInfo: async () => ({ main: { bearer: "token-main" }, environments: {}, up: [] }), environmentView: async () => null, suspect: async () => void suspected++ },
    transcript: async () => null,
    unit: () => ({ unitAccess: async () => null, unitSuspect: async () => {} }),
    sandbox: async () => container,
    assets: { fetch: async () => new Response("not found", { status: 404 }) },
  } as RelayDeps;
  return { deps, sent, suspected: () => suspected };
}
const call = (path: string, init: RequestInit = {}) => new Request(`${ORIGIN}${path}`, { ...init, headers: { accept: "*/*", "sec-fetch-dest": "empty", "sec-fetch-site": "same-origin", ...(init.headers as Record<string, string> | undefined) } });

let warned: Mock<typeof console.warn>;
let failed: Mock<typeof console.error>;
beforeEach(() => {
  warned = spyOn(console, "warn").mockImplementation(() => {});
  failed = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  warned.mockRestore();
  failed.mockRestore();
});

test("GET と HEAD は、接続が切れた失敗のときに1回だけ送り直し、通ればそのまま返す。コンテナを疑わず、送り直したことを記録に残す", async () => {
  for (const method of ["GET", "HEAD"]) {
    const s = setup([CLOSED]);
    const res = await relay(call("/api/auth/session", { method }), s.deps);
    expect([method, res.status, s.sent, s.suspected()]).toEqual([method, 200, [`${method} /api/auth/session`, `${method} /api/auth/session`], 0]);
  }
  expect(warned.mock.calls.map((c) => c[0])).toEqual([`relay retry: ${CLOSED}`, `relay retry: ${CLOSED}`]);
  expect(failed.mock.calls).toEqual([]);
});

test("送り直しても切れたら 502 を返し、コンテナを1回だけ疑う。3回目は送らない", async () => {
  const s = setup([CLOSED, CLOSED, CLOSED]);
  const res = await relay(call("/.well-known/t3/environment"), s.deps);
  expect([res.status, s.sent.length, s.suspected()]).toEqual([502, 2, 1]);
  expect(failed.mock.calls.map((c) => c[0])).toEqual([`relay: ${CLOSED}`]);
});

test("本文のある要求は送り直さない。同じ操作が2回走るため", async () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const s = setup([CLOSED]);
    const res = await relay(call("/api/observability/v1/traces", { method, body: method === "DELETE" ? undefined : "{}" }), s.deps);
    expect([method, res.status, s.sent.length, s.suspected()]).toEqual([method, 502, 1, 1]);
  }
  expect(warned.mock.calls).toEqual([]);
});

test("WebSocket の接続は送り直さない", async () => {
  const s = setup([CLOSED]);
  const res = await relay(call("/ws", { headers: { upgrade: "websocket" } }), s.deps);
  expect([res.status, s.sent.length, s.suspected()]).toEqual([502, 1, 1]);
});

test("ほかの失敗は送り直さない", async () => {
  const s = setup(["Network connection lost."]);
  const res = await relay(call("/api/auth/session"), s.deps);
  expect([res.status, s.sent.length, s.suspected()]).toEqual([502, 1, 1]);
  expect(warned.mock.calls).toEqual([]);
});

test("Durable Object が t3 を読む呼び出しも、同じ決まりで1回だけ送り直し、記録の行の頭を t3 にする", async () => {
  let sent = 0;
  const read = () => resendOnce("t3", async () => (++sent === 1 ? Promise.reject(new Error(CLOSED)) : "ok"));
  expect([await read(), sent]).toEqual(["ok", 2]);
  expect(warned.mock.calls.map((c) => c[0])).toEqual([`t3 retry: ${CLOSED}`]);
  await expect(resendOnce("t3", () => Promise.reject(new Error(CLOSED)))).rejects.toThrow(CLOSED);
  await expect(resendOnce("t3", () => Promise.reject(new Error("t3 MCP: HTTP 500")))).rejects.toThrow("HTTP 500");
});
