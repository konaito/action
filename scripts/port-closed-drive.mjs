#!/usr/bin/env node
// scripts/port-closed-check.sh が使う。同じ要求を、決まった同時数と間隔で送り、結果を1行の JSON で出す。
// 手元（vite の先の Worker の中継）と、コンテナの中（t3 へ直に）の両方で同じものを流すので、node の標準の部品だけで書く。
//
//   [T3_BEARER=<t3 の bearer>] node port-closed-drive.mjs <送り先の URL> <同時数> <間隔のミリ秒> <回数> <keep|fresh|tunnel:ポート> <形> <道>...
//
// keep は接続を使い回し（keep-alive）、fresh は要求ごとに接続を作る。vite は5秒使わない接続を閉じるので、手元からは fresh で送る。
// tunnel:<ポート> は、workerd がコンテナの口へつなぐときと同じ道を、workerd を通さずに通る。ホストに出ているサイドカーの口に CONNECT し、
// できた接続を workerd と同じく5秒まで使い回す。
// 形は get、post、fetch、post0、post401、head、ws、abort、page のどれか。get は GET だけを送る。post は、同時に送るうちの半分を、本文のある POST（t3 の画面が送る
// /api/observability/v1/traces。t3 は本文の無い 204 で答える）にする。post0 は、その POST から本文を抜く。post401 は、POST の行き先を、t3 が本文のある 401 で
// 答える /mcp にする。head は、半分を HEAD にする。ws は、前の回の WebSocket を閉じずに切ってから GET を送り、/ws を開く。abort は、数える GET の前に、同じ数の GET を送って
// 応答を待たずに切る。page はその両方で、読み込みの途中でブラウザが画面を読み込み直すときの形になる。
// fetch は、post と同じ組を node の fetch で送る。同時に送る組を前半と後半に分け、前半の応答を待ってすぐ後半を送る。接続は fetch が使い回すので、keep と fresh の違いは無い。
// tunnel では fetch を使えないので、同じ組を http で送る。
// failed は、最後まで待った要求のうち、応答が 500 以上か、応答が来なかった数。others はそのうちの、GET でない方の分。abandoned は途中で切った GET の数、answered はそのうち切る前に応答が来た数。
// peerClosed は、こちらが閉じる前に相手が閉じた接続の数（fresh では数えない）。closeHeader は、応答に connection: close が付いた数
import { randomBytes } from "node:crypto";
import http from "node:http";

const [base, concArg, gapArg, nArg, mode = "", pattern = "", ...paths] = process.argv.slice(2);
const conc = Number(concArg);
const gapMs = Number(gapArg);
const n = Number(nArg);
const tunnelPort = mode.startsWith("tunnel:") ? Number(mode.slice(7)) : null;
const TRACES = "/api/observability/v1/traces";
const SPAN = JSON.stringify({ resourceSpans: [{ resource: { attributes: [] }, scopeSpans: [{ scope: { name: "port-closed-check" }, spans: [{ traceId: randomBytes(16).toString("hex"), spanId: randomBytes(8).toString("hex"), name: "probe", kind: 1, startTimeUnixNano: "1", endTimeUnixNano: "2", attributes: [] }] }] }] });
const SHAPES = {
  get: {},
  post: { other: { method: "POST", path: TRACES, body: SPAN } },
  fetch: { other: { method: "POST", path: TRACES, body: SPAN }, split: true, fetch: true },
  post0: { other: { method: "POST", path: TRACES, body: "" } },
  post401: { other: { method: "POST", path: "/mcp", body: SPAN } },
  head: { other: { method: "HEAD" } },
  ws: { ws: true },
  abort: { abort: true },
  page: { ws: true, abort: true },
};
const shape = SHAPES[pattern];
if (!base || !paths.length || !(["keep", "fresh"].includes(mode) || tunnelPort > 0) || !shape || ![conc, gapMs, n].every(Number.isFinite) || conc < 1 || n < 1 || gapMs < 0) {
  console.error(`usage: port-closed-drive.mjs <url> <concurrency> <gapMs> <n> <keep|fresh|tunnel:port> <${Object.keys(SHAPES).join("|")}> <path>...`);
  process.exit(2);
}

const REUSE_MS = 5000;
const ABORT_WITHIN_MS = 60;
const WS_PATH = "/ws?orchestrationProtocol=2";
const target = new URL(base);
const bearer = process.env.T3_BEARER ? { authorization: `Bearer ${process.env.T3_BEARER}` } : {};
const viaFetch = Boolean(shape.fetch) && !tunnelPort;
const out = { n, failed: 0, statuses: {}, errors: {}, sockets: 0, peerClosed: mode === "fresh" || viaFetch ? null : 0, closeHeader: 0, ms: 0 };
if (shape.ws) out.ws = { opened: 0, refused: {}, errors: {} };
if (shape.abort) Object.assign(out, { abandoned: 0, answered: 0 });
if (shape.other) out.others = { method: shape.other.method, n: 0, failed: 0 };
let ending = false;
let seed = 1;
const nextAbortMs = () => (seed = (seed * 1103515245 + 12345) % 2147483648) % ABORT_WITHIN_MS;
const add = (bag, key) => (bag[key] = (bag[key] ?? 0) + 1);

const shared = new http.Agent({ keepAlive: mode === "keep", maxSockets: conc });
const seen = new Set();
const lanes = Array.from({ length: conc }, () => ({ socket: null, agent: null, usedAt: 0, mine: false }));

function openTunnel() {
  return new Promise((ok, ng) => {
    const authority = `127.0.0.1:${target.port}`;
    const req = http.request({ host: "127.0.0.1", port: tunnelPort, method: "CONNECT", path: authority, headers: { host: authority, "x-dst-addr": authority } });
    req.on("connect", (res, socket) => (res.statusCode === 200 ? ok(socket) : ng(new Error(`CONNECT ${res.statusCode}`))));
    req.on("error", ng);
    req.end();
  });
}

async function laneAgent(lane) {
  const stale = !lane.socket || lane.socket.destroyed || Date.now() - lane.usedAt >= REUSE_MS;
  if (!stale) return lane.agent;
  if (lane.socket && !lane.socket.destroyed) {
    lane.mine = true;
    lane.socket.destroy();
  }
  const socket = await openTunnel();
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  agent.createConnection = () => socket;
  Object.assign(lane, { socket, agent, usedAt: Date.now(), mine: false });
  out.sockets++;
  socket.on("close", () => {
    if (!ending && !lane.mine && lane.socket === socket) out.peerClosed++;
  });
  return agent;
}

async function once(path, lane, { abandonMs = null, other = null } = {}) {
  const counted = abandonMs === null;
  const fail = (key) => {
    if (key) add(out.errors, key);
    out.failed++;
    if (other) out.others.failed++;
  };
  if (other) out.others.n++;
  if (viaFetch) {
    const body = other?.body ?? null;
    const headers = { "sec-fetch-dest": "empty", "sec-fetch-site": "same-origin", origin: target.origin, ...bearer, ...(body === null ? {} : { "content-type": "application/json" }) };
    try {
      const res = await fetch(new URL(other?.path ?? path, base), { method: other?.method ?? "GET", headers, ...(body === null ? {} : { body }) });
      await res.arrayBuffer();
      add(out.statuses, String(res.status));
      if (res.status >= 500) fail(null);
    } catch (e) {
      fail(e.cause?.code ?? e.message);
    }
    return;
  }
  let agent = shared;
  if (tunnelPort) {
    try {
      agent = await laneAgent(lane);
    } catch (e) {
      if (counted) fail(e.code ?? e.message);
      return;
    }
  }
  await new Promise((done) => {
    const body = other?.body ?? null;
    const headers = { accept: "*/*", "sec-fetch-dest": "empty", "sec-fetch-site": "same-origin", ...bearer, ...(body === null ? {} : { origin: target.origin, "content-type": "application/json", "content-length": Buffer.byteLength(body) }) };
    const req = http.request(new URL(other?.path ?? path, base), { method: other?.method ?? "GET", agent, headers }, (res) => {
      if (!counted) {
        out.answered++;
        res.resume();
        return;
      }
      add(out.statuses, String(res.statusCode));
      if (res.statusCode >= 500) fail(null);
      if ((res.headers.connection ?? "").toLowerCase() === "close") out.closeHeader++;
      res.resume();
      res.on("end", done);
      res.on("error", done);
    });
    if (!counted) {
      out.abandoned++;
      if (lane) lane.mine = true;
      setTimeout(() => {
        req.destroy();
        done();
      }, abandonMs);
    }
    if (!tunnelPort)
      req.on("socket", (socket) => {
        if (seen.has(socket)) return;
        seen.add(socket);
        out.sockets++;
        socket.on("close", () => {
          if (!ending && mode !== "fresh" && counted) out.peerClosed++;
        });
      });
    req.on("error", (e) => {
      if (!counted) return;
      fail(e.code ?? e.message);
      done();
    });
    req.end(body ?? "");
  });
  if (lane) lane.usedAt = Date.now();
}

async function openWebSocket() {
  let tunnel = null;
  if (tunnelPort) {
    try {
      tunnel = await openTunnel();
    } catch (e) {
      add(out.ws.errors, e.code ?? e.message);
      return null;
    }
  }
  return new Promise((done) => {
    const headers = { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": randomBytes(16).toString("base64"), origin: target.origin, ...bearer };
    const req = http.get(new URL(WS_PATH, base), tunnel ? { headers, createConnection: () => tunnel } : { headers, agent: false });
    const lost = (bag, key) => {
      add(bag, key);
      tunnel?.destroy();
      done(null);
    };
    req.on("upgrade", (_res, socket) => {
      out.ws.opened++;
      socket.on("error", () => {});
      done(socket);
    });
    req.on("response", (res) => {
      res.resume();
      lost(out.ws.refused, String(res.statusCode));
    });
    req.on("error", (e) => lost(out.ws.errors, e.code ?? e.message));
  });
}

const started = Date.now();
let page = null;
for (let sent = 0; sent < n; ) {
  page?.destroy();
  const size = Math.min(conc, n - sent);
  if (shape.abort) await Promise.all(Array.from({ length: size }, (_, i) => once(paths[(sent + i) % paths.length], tunnelPort ? lanes[i] : null, { abandonMs: nextAbortMs() })));
  const send = (from, count) => Promise.all(Array.from({ length: count }, (_, k) => once(paths[(sent + from + k) % paths.length], tunnelPort ? lanes[from + k] : null, { other: (from + k) % 2 === 1 ? (shape.other ?? null) : null })));
  const first = shape.split ? Math.floor(size / 2) : size;
  await send(0, first);
  if (first < size) await send(first, size - first);
  sent += size;
  if (shape.ws) page = await openWebSocket();
  if (gapMs && sent < n) await new Promise((r) => setTimeout(r, gapMs));
}
out.ms = Date.now() - started;
ending = true;
page?.destroy();
shared.destroy();
for (const lane of lanes) lane.socket?.destroy();
console.log(JSON.stringify(out));
