// main の退避から repo を分けて置く決まり（#3、lib/parked.ts）。R2 とコンテナは偽物で、失敗の筋を1つずつ流す
import { beforeEach, expect, mock, test } from "bun:test";
import { createHash } from "node:crypto";
import type { Backup } from "../lib/backup";
import type { Session } from "../lib/history";

const DAY = 24 * 3_600_000;
const SECRET = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
const hex = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const enc = (s: string) => new TextEncoder().encode(s);
const read = async (s: ReadableStream<Uint8Array>) => new Uint8Array(await new Response(s).arrayBuffer());

// Workers にだけある口。bun には無いので、同じ動きのものを置く
Object.assign(globalThis, {
  FixedLengthStream: class extends TransformStream<Uint8Array, Uint8Array> {
    constructor(_length: number) {
      super();
    }
  },
});
Object.assign(crypto, {
  DigestStream: class extends WritableStream<Uint8Array> {
    digest: Promise<ArrayBuffer>;
    constructor() {
      const h = createHash("sha256");
      let done!: (v: ArrayBuffer) => void;
      super({ write: (c) => void h.update(c), close: () => done(new Uint8Array(h.digest()).buffer as ArrayBuffer) });
      this.digest = new Promise((ok) => (done = ok));
    }
  },
});

const r2 = { objects: new Map<string, Uint8Array>(), failPut: false, shortPut: false, tamper: false, missing: false, gets: 0, puts: 0, deletes: [] as string[] };
mock.module("void/storage", () => ({
  createStorage: () => ({
    put: async (k: string, body: ReadableStream<Uint8Array>) => {
      r2.puts++;
      const b = await read(body);
      if (r2.failPut) throw new Error("r2 put failed");
      r2.objects.set(k, r2.shortPut ? b.slice(0, b.length - 1) : b);
      return { size: b.length };
    },
    get: async (k: string) => {
      r2.gets++;
      const b = r2.objects.get(k);
      if (!b || r2.missing) return null;
      const out = r2.tamper ? b.map((x, i) => (i === 0 ? x ^ 1 : x)) : b;
      return { size: out.length, body: new Blob([out as Uint8Array<ArrayBuffer>]).stream() };
    },
    delete: async (k: string) => {
      r2.objects.delete(k);
      r2.deletes.push(k);
    },
  }),
}));
const { parkable, refusal, reconcile, settled, parkedFor, Parking, PARK_IDLE_MS, PARK_MAX_BYTES, PARK_PER_STOP, parkedPrefix } = await import("../lib/parked");
type Parked = import("../lib/parked").Parked;
type Looked = import("../lib/parked").Looked;

const NOW = Date.now();
const ROOT = "/home/node/work/octo/app";
const PATHS = ["work/octo/app", ".t3/worktrees/app/a", ".claude/projects/-home-node-work-octo-app"];
const row = (threadId: string, p: Partial<Session> = {}): Session => ({
  threadId,
  title: threadId,
  repo: "octo/app",
  branch: "main",
  worktreePath: null,
  threadPath: `/threads/e/${threadId}`,
  status: "completed",
  createdAt: NOW - 40 * DAY,
  updatedAt: NOW - 20 * DAY,
  pr: null,
  runId: null,
  issue: null,
  source: "ui",
  error: null,
  root: ROOT,
  ...p,
});
const entry = (p: Partial<Parked> = {}): Parked => ({ id: "p1", root: ROOT, paths: PATHS, threads: ["t1"], object: `${parkedPrefix}p1.bin`, keyBox: "box", size: 10, sha256: "0".repeat(64), bytes: 100, at: 1_000, state: "parked", session: "s1", droppedAt: 1_100, ...p });

// ---- 決まり

test("分ける候補は、main の会話が全部14日動いていないプロジェクトだけ。長く動いていない順に並ぶ", () => {
  const other = "/home/node/work/octo/other";
  const sessions = [
    row("t1"),
    row("t2", { updatedAt: NOW - 15 * DAY }),
    row("o1", { root: other, updatedAt: NOW - 30 * DAY }),
    row("recent", { root: "/home/node/work/octo/recent", updatedAt: NOW - 13 * DAY }),
    row("mixed-old", { root: "/home/node/work/octo/mixed" }),
    row("mixed-new", { root: "/home/node/work/octo/mixed", updatedAt: NOW - DAY }),
    row("running", { root: "/home/node/work/octo/running", status: "running" }),
    row("unit", { root: "/home/node/work/octo/unit", container: "run-1" }),
    row("scratch", { root: "/home/node/.t3/scratch" }),
    row("none", { root: undefined }),
  ];
  expect(parkable({ sessions, busy: new Set(), parked: [], now: NOW })).toEqual([other, ROOT]);
  expect(parkable({ sessions, busy: new Set(["t2"]), parked: [], now: NOW })).toEqual([other]);
  expect(parkable({ sessions, busy: new Set(), parked: [entry({ root: other })], now: NOW })).toEqual([ROOT]);
  expect(PARK_IDLE_MS).toBe(14 * DAY);
});

test("自動の Settled が進めた updatedAt では数えない。一覧から消えた会話は、候補を止めない", () => {
  const settledRow = row("t1", { updatedAt: NOW - DAY, settledAt: NOW - 20 * DAY });
  expect(parkable({ sessions: [settledRow, row("gone", { gone: true, updatedAt: NOW })], busy: new Set(), parked: [], now: NOW })).toEqual([ROOT]);
});

test("コンテナが t3 の DB で見た会話で確かめ直す。動いている会話、run が使う会話、最近動いた会話があれば分けない", () => {
  const looked = (threads: { id: string; updatedAt: number; active: boolean }[]) => ({ ok: true as const, paths: PATHS, bytes: 1, threads });
  const sessions = new Map([["t1", row("t1")]]);
  const old = { id: "t1", updatedAt: NOW - DAY, active: false };
  expect(refusal({ looked: looked([old]), sessions, busy: new Set(), now: NOW })).toBeNull();
  expect(refusal({ looked: looked([{ ...old, active: true }]), sessions, busy: new Set(), now: NOW })).toBe("active");
  expect(refusal({ looked: looked([old]), sessions, busy: new Set(["t1"]), now: NOW })).toBe("run");
  expect(refusal({ looked: looked([old, { id: "child", updatedAt: NOW - DAY, active: false }]), sessions, busy: new Set(), now: NOW })).toBe("recent");
  expect(refusal({ looked: looked([old, { id: "child", updatedAt: NOW - 15 * DAY, active: false }]), sessions, busy: new Set(), now: NOW })).toBeNull();
  expect(refusal({ looked: looked([old, { id: "child", updatedAt: Number.NaN, active: false }]), sessions, busy: new Set(), now: NOW })).toBe("recent");
  expect(refusal({ looked: looked([]), sessions, busy: new Set(), now: NOW })).toBe("no-thread");
});

test("展開後の大きさが上限を超える repo は分けない。止める流れを alarm の時間の中に収めるため", () => {
  const sessions = new Map([["t1", row("t1")]]);
  const threads = [{ id: "t1", updatedAt: NOW - 20 * DAY, active: false }];
  const at = (bytes: number) => refusal({ looked: { ok: true, paths: PATHS, bytes, threads }, sessions, busy: new Set(), now: NOW });
  expect([at(PARK_MAX_BYTES), at(PARK_MAX_BYTES + 1)]).toEqual([null, "too-large"]);
});

test("起動の突き合わせ: 包む途中の控えは捨て、R2 に置き終えた控えは分けた物として残し、ホームの写しを外す", () => {
  const r = reconcile([entry({ id: "a", state: "packing", droppedAt: undefined }), entry({ id: "b", state: "packed", droppedAt: undefined })], 5_000);
  expect(r.discard.map((p) => p.id)).toEqual(["a"]);
  expect(r.keep.map((p) => [p.id, p.state])).toEqual([["b", "parked"]]);
  expect(r.stale.map((p) => p.id)).toEqual(["b"]);
});

test("起動の突き合わせ: 外した後の保存を戻したときは、ホームに触らない。外す前の保存を戻したときは、ホームの写しを外す", () => {
  expect(reconcile([entry()], 2_000).stale).toEqual([]);
  expect(reconcile([entry()], 1_050).stale.map((p) => p.id)).toEqual(["p1"]);
  expect(reconcile([entry()], 0).stale.map((p) => p.id)).toEqual(["p1"]);
  expect(reconcile([entry({ unclean: true })], 2_000).stale.map((p) => p.id)).toEqual(["p1"]);
});

test("起動の突き合わせ: 戻した後の保存が無ければ、分けて置いた状態に戻し、ホームの写しを外す", () => {
  const restored = entry({ state: "restored", restoredAt: 3_000 });
  const back = reconcile([restored], 2_000);
  expect(back.keep.map((p) => [p.state, p.restoredAt])).toEqual([["parked", undefined]]);
  expect(back.stale.map((p) => p.id)).toEqual(["p1"]);
  const kept = reconcile([restored], 4_000);
  expect(kept.keep.map((p) => p.state)).toEqual(["restored"]);
  expect(kept.stale).toEqual([]);
});

test("R2 の物を消すのは、残している戻せる退避の全部が、戻した後に保存したものになってから", () => {
  const p = entry({ state: "restored", restoredAt: 3_000 });
  const b = (at: number, broken?: boolean): Backup => ({ object: `o${at}`, keyBox: "k", size: 1, at, live: false, ...(broken ? { broken } : {}) });
  expect(settled([p], [b(5_000), b(4_000), b(2_000)])).toEqual([]);
  expect(settled([p], [b(6_000), b(5_000), b(4_000)])).toEqual([p]);
  expect(settled([p], [b(6_000), b(2_000, true)])).toEqual([p]);
  expect(settled([p], [])).toEqual([]);
  expect(settled([entry()], [b(6_000)])).toEqual([]);
});

test("分けた物は、会話の id でも、プロジェクトの根でも引ける。戻した物は引けない", () => {
  const list = [entry()];
  expect(parkedFor(list, { threadId: "t1" })?.id).toBe("p1");
  expect(parkedFor(list, { root: ROOT })?.id).toBe("p1");
  expect(parkedFor(list, { threadId: "new", root: ROOT })?.id).toBe("p1");
  expect(parkedFor(list, { threadId: "x", root: "/home/node/work/octo/other" })).toBeUndefined();
  expect(parkedFor([entry({ state: "restored" })], { threadId: "t1" })).toBeUndefined();
});

// ---- 流れ。偽のホームは、パスから中身への表

const home = new Map<string, string>();
const box = { fail: {} as { pack?: boolean; drop?: boolean; restore?: boolean; look?: boolean }, calls: [] as string[], looks: {} as Record<string, Looked>, file: new Uint8Array(), restoreGate: null as Promise<void> | null };
const container = {
  parkLook: async (root: string) => {
    box.calls.push(`look ${root}`);
    if (box.fail.look) throw new Error("look failed");
    return box.looks[root] ?? { ok: false as const, reason: "missing" };
  },
  parkPack: async (_key: string, paths: string[]) => {
    box.calls.push("pack");
    if (box.fail.pack) throw new Error("pack failed");
    box.file = enc(JSON.stringify(paths.map((p) => [p, home.get(p)])));
    return { ok: true as const, size: box.file.length, sha256: hex(box.file), ms: 1, paths, bytes: 100 };
  },
  readParked: async () => new Blob([box.file as Uint8Array<ArrayBuffer>]).stream() as ReadableStream<Uint8Array>,
  parkDrop: async (paths: string[]) => {
    box.calls.push("drop");
    if (box.fail.drop) throw new Error("drop failed");
    let dropped = 0;
    for (const p of paths) if (home.delete(p)) dropped++;
    return { dropped, missing: paths.length - dropped };
  },
  parkRestore: async (body: ReadableStream<Uint8Array>, _key: string, paths: string[]) => {
    box.calls.push("restore");
    const b = await read(body);
    await box.restoreGate;
    if (box.fail.restore) throw new Error("park.mjs restore (exit 1): interrupted");
    let files: [string, string][];
    try {
      files = JSON.parse(new TextDecoder().decode(b));
    } catch {
      throw new Error("park.mjs restore (exit 1): the parked repository is damaged");
    }
    const taken = paths.find((p) => home.has(p));
    if (taken) return { ok: false as const, reason: "exists", path: taken };
    for (const [p, v] of files) home.set(p, v);
    return { ok: true as const, ms: 1, checkMs: 1, size: b.length };
  },
};
const store = new Map<string, unknown>();
const kv = { get: async (k: string) => structuredClone(store.get(k)), put: async (k: string, v: unknown) => void store.set(k, structuredClone(v)) };
const notes: [string, Record<string, unknown> | undefined][] = [];
const parking = () => new Parking(kv as never, { AGENT_CLOUD_SECRET: SECRET, STORAGE: {} as never }, container, async (event, data) => void notes.push([event, data]));
const list = () => (store.get("parked") ?? []) as Parked[];
const fill = () => PATHS.forEach((p, i) => home.set(p, `v${i}`));
const looked = (threads = [{ id: "t1", updatedAt: NOW - 20 * DAY, active: false }]): Looked => ({ ok: true, paths: PATHS, bytes: 100, threads });
const stop = (p: InstanceType<typeof Parking>, session = "s1", sessions = [row("t1")]) => p.parkIdle({ session, sessions, busy: new Set() });
const events = () => notes.map(([e]) => e);
/** 起動の突き合わせの後に成り立つこと。分けて置いたもののパスはホームに1つも無く、戻したもののパスは全部ある */
function expectConsistent() {
  for (const p of list()) {
    if (p.state === "parked" && !p.unclean) expect(p.paths.filter((x) => home.has(x))).toEqual([]);
    if (p.state === "restored") expect(p.paths.filter((x) => !home.has(x))).toEqual([]);
  }
}

beforeEach(() => {
  home.clear();
  store.clear();
  notes.length = 0;
  Object.assign(r2, { failPut: false, shortPut: false, tamper: false, missing: false, gets: 0, puts: 0, deletes: [] });
  r2.objects.clear();
  Object.assign(box, { fail: {}, calls: [], looks: { [ROOT]: looked() }, file: new Uint8Array(), restoreGate: null });
  fill();
});

test("分けて置く: R2 に置き、読み戻して大きさとハッシュが合ってから、ホームから外す", async () => {
  await stop(parking());
  const [p] = list();
  expect(p).toMatchObject({ root: ROOT, paths: PATHS, threads: ["t1"], state: "parked", session: "s1", size: box.file.length, sha256: hex(box.file) });
  expect(p.object.startsWith(parkedPrefix)).toBe(true);
  expect(r2.objects.get(p.object)).toEqual(box.file);
  expect([r2.puts, r2.gets]).toEqual([1, 1]);
  expect([...home.keys()]).toEqual([]);
  expect(box.calls).toEqual([`look ${ROOT}`, "pack", "drop"]);
  expect(events()).toEqual(["repo-park-checked", "repo-parked"]);
  expect(notes[0][1]).toEqual({ projects: 1, held: 0, idle: 1, waiting: 0 });
});

test("R2 に書けなかった回は、ホームから外さず、控えも残さない", async () => {
  r2.failPut = true;
  await stop(parking());
  expect(list()).toEqual([]);
  expect(r2.objects.size).toBe(0);
  expect([...home.keys()]).toEqual(PATHS);
  expect(box.calls).not.toContain("drop");
  expect(events()).toEqual(["repo-park-checked", "repo-park-failed"]);
});

test("読み戻した中身が合わない回は、ホームから外さず、R2 の物を消す", async () => {
  r2.tamper = true;
  await stop(parking());
  expect(list()).toEqual([]);
  expect(r2.objects.size).toBe(0);
  expect(r2.deletes.length).toBe(1);
  expect([...home.keys()]).toEqual(PATHS);
  expect(box.calls).not.toContain("drop");
  expect(notes[1]).toEqual(["repo-park-failed", expect.objectContaining({ repo: "octo/app" })]);
});

test("読み戻した大きさが合わない回と、読み戻せない回も、ホームから外さない", async () => {
  r2.shortPut = true;
  await stop(parking());
  expect([list(), [...home.keys()], r2.objects.size]).toEqual([[], PATHS, 0]);
  r2.shortPut = false;
  r2.missing = true;
  store.delete("parkSkipped");
  await stop(parking(), "s2");
  expect([list(), [...home.keys()], r2.objects.size]).toEqual([[], PATHS, 0]);
  expect(box.calls.filter((c) => c === "pack").length).toBe(2);
  expect(box.calls).not.toContain("drop");
});

test("まとめるのに失敗した回と、確かめ直しで断った回は、R2 に書かない", async () => {
  box.fail.pack = true;
  await stop(parking());
  expect([list(), r2.puts, [...home.keys()]]).toEqual([[], 0, PATHS]);
  box.fail.pack = false;
  store.delete("parkSkipped");
  box.looks[ROOT] = looked([{ id: "t1", updatedAt: NOW, active: true }]);
  await stop(parking());
  expect([list(), r2.puts, [...home.keys()]]).toEqual([[], 0, PATHS]);
  expect(notes.at(-1)).toEqual(["repo-park-skipped", { repo: "octo/app", reason: "active" }]);
});

test("分ける処理は投げない。止める流れの保存を止めないため", async () => {
  box.fail.look = true;
  await expect(stop(parking())).resolves.toBeUndefined();
  box.fail = { drop: true };
  store.delete("parkSkipped");
  await expect(stop(parking())).resolves.toBeUndefined();
  expect(box.calls.at(-1)).toBe("drop");
  store.set("parked", "broken");
  await expect(stop(parking())).resolves.toBeUndefined();
});

test("ホームから外せなかった回は、R2 の物を残す。次の起動で分けた物として扱い、ホームの写しを外す", async () => {
  box.fail.drop = true;
  await stop(parking());
  expect(list().map((p) => p.state)).toEqual(["packed"]);
  expect([...home.keys()]).toEqual(PATHS);
  expect(r2.objects.size).toBe(1);
  box.fail.drop = false;
  await parking().afterRestore(NOW + 1);
  expect(list().map((p) => p.state)).toEqual(["parked"]);
  expect(r2.objects.size).toBe(1);
  expectConsistent();
  expect([...home.keys()]).toEqual([]);
});

test("ホームから外した後に控えを書けなかった回も、R2 の物を消さない。やり直しで分けた物になる", async () => {
  let dropped = false;
  const failing = {
    ...kv,
    put: async (k: string, v: unknown) => {
      if (k === "parked" && !dropped && home.size === 0) {
        dropped = true;
        throw new Error("storage failed");
      }
      await kv.put(k, v);
    },
  };
  const env = { AGENT_CLOUD_SECRET: SECRET, STORAGE: {} as never };
  await stop(new Parking(failing as never, env, container, async (event, data) => void notes.push([event, data])));
  expect(dropped).toBe(true);
  expect(list().map((p) => p.state)).toEqual(["packed"]);
  expect(r2.objects.get(list()[0].object)).toEqual(box.file);
  await stop(parking());
  expect(list().map((p) => p.state)).toEqual(["parked"]);
  await parking().unpark(list()[0].id);
  expect([...home.keys()].sort()).toEqual([...PATHS].sort());
});

test("分け終えた後に記録を書けなかった回も、R2 の物と控えを残す", async () => {
  const env = { AGENT_CLOUD_SECRET: SECRET, STORAGE: {} as never };
  await stop(
    new Parking(kv as never, env, container, async (event) => {
      if (event === "repo-parked") throw new Error("note failed");
    }),
  );
  expect(list().map((p) => p.state)).toEqual(["parked"]);
  expect(r2.objects.size).toBe(1);
});

test("同じ停止のやり直しでは、外し終えていない控えを先に外し終える。包む途中の控えは捨てる", async () => {
  box.fail.drop = true;
  await stop(parking());
  box.fail.drop = false;
  await stop(parking(), "s1", []);
  expect(list().map((p) => p.state)).toEqual(["parked"]);
  expect([...home.keys()]).toEqual([]);
  store.set("parked", [entry({ id: "half", state: "packing", droppedAt: undefined, session: "s9", object: `${parkedPrefix}half.bin` })]);
  r2.objects.set(`${parkedPrefix}half.bin`, enc("x"));
  await stop(parking(), "s9", []);
  expect([list(), r2.objects.has(`${parkedPrefix}half.bin`)]).toEqual([[], false]);
});

test("分けられなかった repo は、理由と時刻を控え、次の停止では別の候補を試す。同じ repo をもう一度試すのは、時間がたってから", async () => {
  const roots = [1, 2, 3, 4].map((i) => `/home/node/work/octo/r${i}`);
  const sessions = roots.map((r, i) => row(r, { root: r, updatedAt: NOW - (30 - i) * DAY }));
  const ok = (r: string): Looked => ({ ok: true, paths: [`work/octo/${r.split("/").at(-1)}`], bytes: 1, threads: [{ id: r, updatedAt: 0, active: false }] });
  box.looks = { [roots[0]]: { ok: false, reason: "not-a-clone" }, [roots[1]]: { ok: false, reason: "worktree-outside" }, [roots[2]]: { ok: true, paths: ["work/octo/r3"], bytes: 1, threads: [{ id: roots[2], updatedAt: NOW, active: true }] }, [roots[3]]: ok(roots[3]) };
  const p = parking();
  await stop(p, "s1", sessions);
  expect(list()).toEqual([]);
  expect(Object.entries((store.get("parkSkipped") ?? {}) as Record<string, { reason: string }>).map(([r, v]) => [r, v.reason])).toEqual([[roots[0], "not-a-clone"], [roots[1], "worktree-outside"], [roots[2], "active"]]);
  box.calls.length = 0;
  await stop(p, "s2", sessions);
  expect(box.calls).toEqual([`look ${roots[3]}`, "pack", "drop"]);
  expect(list().map((x) => x.root)).toEqual([roots[3]]);

  box.calls.length = 0;
  const skipped = store.get("parkSkipped") as Record<string, { at: number; reason: string }>;
  store.set("parkSkipped", Object.fromEntries(Object.entries(skipped).map(([r, v]) => [r, { ...v, at: v.at - 2 * DAY }])));
  await stop(p, "s3", sessions);
  expect(box.calls).toEqual([`look ${roots[2]}`]);
  store.set("parkSkipped", Object.fromEntries(Object.entries(skipped).map(([r, v]) => [r, { ...v, at: v.at - 15 * DAY }])));
  box.calls.length = 0;
  await stop(p, "s4", sessions);
  expect(box.calls).toEqual(roots.slice(0, 3).map((r) => `look ${r}`));
});

test("まとめる途中で切れた repo と、R2 で失敗した repo は、次の停止で試さない。分けられたら控えを消す", async () => {
  const p = parking();
  r2.failPut = true;
  await stop(p);
  expect((store.get("parkSkipped") as Record<string, { reason: string }>)[ROOT].reason).toBe("failed");
  r2.failPut = false;
  box.calls.length = 0;
  await stop(p, "s2");
  expect([box.calls, list()]).toEqual([[], []]);

  store.set("parkSkipped", { [ROOT]: { at: Date.now() - 15 * DAY, reason: "failed" } });
  box.fail.pack = true;
  await stop(p, "s3");
  expect((store.get("parkSkipped") as Record<string, { reason: string }>)[ROOT].reason).toBe("failed");
  store.set("parkSkipped", { [ROOT]: { at: Date.now() - 15 * DAY, reason: "interrupted" } });
  box.fail.pack = false;
  await stop(p, "s4");
  expect(list().map((x) => x.state)).toEqual(["parked"]);
  expect(store.get("parkSkipped")).toEqual({});
});

test(`1回の停止で分けるのは ${PARK_PER_STOP} 件まで`, async () => {
  const roots = [1, 2, 3, 4, 5].map((i) => `/home/node/work/octo/r${i}`);
  for (const r of roots) box.looks[r] = { ok: true, paths: [`work/octo/${r.split("/").at(-1)}`], bytes: 1, threads: [{ id: r, updatedAt: 0, active: false }] };
  await stop(parking(), "s1", roots.map((r, i) => row(r, { root: r, updatedAt: NOW - (30 - i) * DAY })));
  expect(list().map((p) => p.root)).toEqual(roots.slice(0, PARK_PER_STOP));
});

test("戻す: ホームへ戻し、R2 の物は、戻した後の保存が3つそろうまで消さない", async () => {
  const p = parking();
  await stop(p);
  const [e] = list();
  await p.unpark(e.id);
  expect([...home.entries()]).toEqual(PATHS.map((x, i) => [x, `v${i}`]));
  expect(list()[0]).toMatchObject({ state: "restored" });
  expect(list()[0].restoredAt).toBeGreaterThan(0);
  expect(r2.objects.size).toBe(1);
  const at = list()[0].restoredAt!;
  const b = (t: number): Backup => ({ object: `o${t}`, keyBox: "k", size: 1, at: t, live: false });
  store.set("backups", [b(at + 1), b(at - 1)]);
  await p.afterSave();
  expect(r2.objects.size).toBe(1);
  store.set("backups", [b(at + 3), b(at + 2), b(at + 1)]);
  await p.afterSave();
  expect([r2.objects.size, list()]).toEqual([0, []]);
  expect(events()).toEqual(["repo-park-checked", "repo-parked", "repo-unparked"]);
});

test("戻す物が R2 に無い回は、理由を投げ、控えを残す", async () => {
  const p = parking();
  await stop(p);
  r2.missing = true;
  const err = await p.unpark(list()[0].id).catch((e) => e);
  expect(err.msg).toEqual({ code: "parked_missing", args: { repo: "octo/app" } });
  expect(list()[0]).toMatchObject({ state: "parked", error: { code: "parked_missing" } });
  expect([...home.keys()]).toEqual([]);
  expect(r2.deletes).toEqual([]);
});

test("戻す物が壊れている回と、戻す途中で止まった回は、理由を投げ、R2 の物を消さない。直ればもう一度戻せる", async () => {
  const p = parking();
  await stop(p);
  const id = list()[0].id;
  const object = list()[0].object;
  const good = r2.objects.get(object)!;
  r2.objects.set(object, enc("{broken"));
  const damaged = await p.unpark(id).catch((e) => e);
  expect(damaged.msg.code).toBe("parked_restore_failed");
  expect([list()[0].state, r2.objects.has(object), [...home.keys()]]).toEqual(["parked", true, []]);
  r2.objects.set(object, good);
  box.fail.restore = true;
  const cut = await p.unpark(id).catch((e) => e);
  expect(cut.msg.code).toBe("parked_restore_failed");
  expect([list()[0].state, r2.objects.has(object), [...home.keys()]]).toEqual(["parked", true, []]);
  expect(events().filter((e) => e === "repo-unpark-failed").length).toBe(2);
  box.fail.restore = false;
  await p.unpark(id);
  expect(list()[0]).toMatchObject({ state: "restored" });
  expect(list()[0].error).toBeUndefined();
  expect([...home.keys()].sort()).toEqual([...PATHS].sort());
});

test("置き先に物がある回は、上書きせずに理由を投げる", async () => {
  const p = parking();
  await stop(p);
  home.set(PATHS[0], "new clone");
  const err = await p.unpark(list()[0].id).catch((e) => e);
  expect(err.msg).toEqual({ code: "parked_exists", args: { repo: "octo/app", path: PATHS[0] } });
  expect(home.get(PATHS[0])).toBe("new clone");
  expect([list()[0].state, r2.objects.size]).toEqual(["parked", 1]);
});

test("同じ repo を同時に2回頼まれても、戻すのは1回", async () => {
  const p = parking();
  await stop(p);
  let open!: () => void;
  box.restoreGate = new Promise((ok) => (open = ok));
  const both = Promise.all([p.unpark(list()[0].id), p.unpark(list()[0].id)]);
  open();
  await both;
  expect(box.calls.filter((c) => c === "restore").length).toBe(1);
  await p.unpark(list()[0].id);
  expect(box.calls.filter((c) => c === "restore").length).toBe(1);
});

test("起動: 外す前の退避へ戻った回は、ホームに戻った古い写しを外す。ふだんの起動は、コンテナにも R2 にも触らない", async () => {
  const p = parking();
  await stop(p);
  const before = { calls: box.calls.length, gets: r2.gets };
  expect(await p.afterRestore(list()[0].droppedAt! + 1)).toBe(false);
  expect([box.calls.length, r2.gets]).toEqual([before.calls, before.gets]);
  fill();
  await p.afterRestore(list()[0].droppedAt! - 1);
  expectConsistent();
  expect([...home.keys()]).toEqual([]);
  expect(events()).toContain("repo-park-redone");
});

test("起動: 戻した後の保存が無い退避へ戻った回は、分けて置いた状態に戻す。もう一度戻せる", async () => {
  const p = parking();
  await stop(p);
  await p.unpark(list()[0].id);
  home.set(PATHS[0], "half");
  await p.afterRestore(list()[0].restoredAt! - 1);
  expect(list()[0].state).toBe("parked");
  expectConsistent();
  await p.unpark(list()[0].id);
  expect(home.get(PATHS[0])).toBe("v0");
  expectConsistent();
});

test("起動: 古い写しを外せなかった回は印を残し、戻す前か次の起動で外す", async () => {
  const p = parking();
  await stop(p);
  fill();
  home.set(PATHS[0], "stale");
  box.fail.drop = true;
  await expect(p.afterRestore(0)).resolves.toBe(true);
  expect(list()[0]).toMatchObject({ state: "parked", unclean: true });
  box.fail.drop = false;
  await p.unpark(list()[0].id);
  expect(home.get(PATHS[0])).toBe("v0");
  expect(list()[0].unclean).toBeUndefined();

  store.set("parked", [entry({ unclean: true })]);
  fill();
  await p.afterRestore(5_000);
  expect(list()[0].unclean).toBeUndefined();
  expect([...home.keys()]).toEqual([]);
});

test("起動: 包む途中で止まった控えは、R2 の物ごと捨てる。ホームには触らない", async () => {
  store.set("parked", [entry({ id: "half", state: "packing", droppedAt: undefined, object: `${parkedPrefix}half.bin` })]);
  r2.objects.set(`${parkedPrefix}half.bin`, enc("x"));
  await parking().afterRestore(5_000);
  expect([list(), r2.objects.size, [...home.keys()]]).toEqual([[], 0, PATHS]);
});

test("起動: 頼まれていた repo は、t3 を起こす前に戻す。戻せなくても起動は止めない", async () => {
  const p = parking();
  await stop(p);
  await p.want(list()[0].id);
  await p.afterRestore(NOW + 1);
  expect(list()[0]).toMatchObject({ state: "restored" });
  expect(list()[0].wanted).toBeUndefined();

  home.clear();
  fill();
  store.clear();
  r2.objects.clear();
  await stop(p, "s3");
  await p.want(list()[0].id);
  r2.missing = true;
  await expect(p.afterRestore(NOW + 1)).resolves.toBe(true);
  expect(list()[0]).toMatchObject({ state: "parked", error: { code: "parked_missing" } });
  expect(list()[0].wanted).toBeUndefined();
});
