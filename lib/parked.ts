// main の退避から分けて置く repo（#3、docs/05 の「動いていない repo を分けて置く」）。
// 1件は t3 のプロジェクト1つで、clone、その clone の worktree、Claude Code の記録を1つの暗号化した物にまとめて R2 に置く。
// 記録だけを分けない。記録だけが無いと、t3 0.1.16 は2回目の送信で新しい Claude のセッションに切り替える（2026-12-27 に確かめた）。
// clone ごと無ければ、t3 は送信を断るか失敗にする。
// test/parked.test.ts と test/isolated/park-flow.ts で確かめる
import { createStorage } from "void/storage";
import type { Backup } from "./backup";
import type { Container } from "./container";
import { open, seal, toB64 } from "./crypto";
import { ended, IDLE_WORKTREE_MS, idleSince, inMain, type Session } from "./history";
import { AppError, msg, textOf, type Text } from "./messages";
import { message } from "./redact";

/**
 * packing: R2 に置いて確かめる前。packed: R2 に置いて確かめたが、ホームにまだある。parked: ホームから外した。
 * restored: ホームへ戻したが、R2 の物をまだ消していない
 */
export type ParkedState = "packing" | "packed" | "parked" | "restored";
export type Parked = {
  id: string;
  /** clone の絶対パス（t3 のプロジェクトの根） */
  root: string;
  /** ホームから見たパス。clone、worktree、Claude Code の記録 */
  paths: string[];
  /** そのプロジェクトの会話の全部。子の会話と fork も入る */
  threads: string[];
  object: string;
  keyBox: string;
  size: number;
  sha256: string;
  /** 展開後の大きさ */
  bytes: number;
  /** 包み始めた時刻 */
  at: number;
  state: ParkedState;
  /** 包んだ起動の id（lib/lifecycle.ts の Session.id） */
  session: string;
  /** ホームから外し終えた時刻。これより後に始めた保存には、この repo が入っていない */
  droppedAt?: number;
  /** ホームへ戻し終えた時刻。これより後に始めた保存には、この repo が入っている */
  restoredAt?: number;
  /** ホームに古い写しが残っているかもしれない。戻す前か、次の起動で外す */
  unclean?: boolean;
  /** 起動の途中に戻すよう頼まれた */
  wanted?: boolean;
  /** 最後に戻せなかった理由 */
  error?: Text;
};

export const PARK_IDLE_MS = IDLE_WORKTREE_MS;
/** 1回の停止で分ける数。停止を長くしすぎないため */
export const PARK_PER_STOP = 3;
/** 1回の停止で、次の repo を包み始めてよい時間 */
export const PARK_BUDGET_MS = 90_000;
/**
 * これより大きい repo（展開後）は分けない。止める流れは Durable Object の alarm の中で動き、alarm は15分で切られる。
 * まとめる、R2 へ書く、読み戻す時間を、lib/container.ts の park の時間切れと合わせて、その中に収める
 */
export const PARK_MAX_BYTES = 1024 * 1024 * 1024;
/**
 * 分けられなかった repo を、次に試すまでの時間。同じ repo を停止のたびに試すと、止める時間が毎回延び、後ろの候補に順番が回らない。
 * 会話が動いていた（active、run、recent）は1日、ほか（clone でない、R2 の失敗、途中で切れたなど）は PARK_IDLE_MS
 */
export const PARK_RETRY_SOON_MS = 24 * 3_600_000;
const SOON = new Set(["active", "run", "recent"]);
export type ParkSkip = { at: number; reason: string };
const waits = (s: ParkSkip | undefined, now: number) => s !== undefined && now - s.at < (SOON.has(s.reason) ? PARK_RETRY_SOON_MS : PARK_IDLE_MS);
const WORK = "/home/node/work/";
export const parkedPrefix = "workspaces/main/parked/";
export const repoNameOf = (root: string) => (root.startsWith(WORK) ? root.slice(WORK.length) : root);
/** GitHub の repo（owner/name）を、github.mjs の open が clone を置く場所にする */
export const rootOfRepo = (repo: string) => `${WORK}${repo}`;

/** コンテナの park.mjs が返す形 */
export type Looked = { ok: true; paths: string[]; bytes: number; threads: { id: string; updatedAt: number; active: boolean }[] } | { ok: false; reason: string };
export type Packed = { ok: true; size: number; sha256: string; ms: number; paths: string[]; bytes: number } | { ok: false; reason: string };
export type Unpacked = { ok: true; ms: number; checkMs: number; size: number } | { ok: false; reason: string; path?: string };

const rests = (s: Session, busy: ReadonlySet<string>, now: number) => ended(s) && !busy.has(s.threadId) && now - idleSince(s) >= PARK_IDLE_MS;

/** main の、消えていない会話を、プロジェクトの根ごとに分ける。根が ~/work の外の会話と、根の分からない会話は入れない */
function projectRoots(sessions: Session[]): Map<string, Session[]> {
  const by = new Map<string, Session[]>();
  for (const s of sessions) if (inMain(s) && !s.gone && s.root?.startsWith(WORK)) by.set(s.root, [...(by.get(s.root) ?? []), s]);
  return by;
}

/** 分けて置く候補の根。main の、消えていない行が全部 PARK_IDLE_MS 動いていない根だけ。少し前に分けられなかった根は入れない。長く動いていない順 */
export function parkable(a: { sessions: Session[]; busy: ReadonlySet<string>; parked: Parked[]; skipped?: Record<string, ParkSkip>; now: number }): string[] {
  const held = new Set(a.parked.map((p) => p.root));
  return [...projectRoots(a.sessions)]
    .filter(([root, rows]) => !held.has(root) && !waits(a.skipped?.[root], a.now) && rows.every((s) => rests(s, a.busy, a.now)))
    .map(([root, rows]) => ({ root, last: Math.max(...rows.map(idleSince)) }))
    .sort((x, y) => x.last - y.last)
    .map((x) => x.root);
}

/**
 * コンテナが t3 の DB で見た会話で確かめ直す。分けない理由を返す。控えに無い会話（子、fork、一覧から消えた会話）は t3 の updated_at で見る。
 * t3 は自動の Settled で updated_at を進めるので、控えに無い会話があるプロジェクトは、分けるのが遅れることがある
 */
export function refusal(a: { looked: Extract<Looked, { ok: true }>; sessions: Map<string, Session>; busy: ReadonlySet<string>; now: number }): string | null {
  if (a.looked.bytes > PARK_MAX_BYTES) return "too-large";
  for (const t of a.looked.threads) {
    if (t.active) return "active";
    if (a.busy.has(t.id)) return "run";
    const row = a.sessions.get(t.id);
    // 時刻が読めなかった会話（NaN）は、動いたかもしれないので分けない
    if (row && !row.gone && inMain(row) ? !rests(row, a.busy, a.now) : !(a.now - t.updatedAt >= PARK_IDLE_MS)) return "recent";
  }
  return a.looked.threads.length ? null : "no-thread";
}

/**
 * 退避を戻した直後の突き合わせ。savedAt は、戻した退避を保存し始めた時刻（退避が無ければ 0）。
 * - discard: R2 に置いて確かめる前に止まったもの。戻した退避に repo が入っているので、R2 の物を捨てる
 * - stale: ホームに写しが残っているかもしれないもの。R2 の物と同じ中身か、それより古いので、ホームから外す。
 *   当たるのは、外し終える前に止まったもの、外す前の保存を戻したもの、戻した後の保存が無いもの、前に外せなかったもの
 */
export function reconcile(parked: Parked[], savedAt: number): { keep: Parked[]; discard: Parked[]; stale: Parked[] } {
  const keep: Parked[] = [];
  const discard: Parked[] = [];
  const stale: Parked[] = [];
  for (const p of parked) {
    if (p.state === "packing") {
      discard.push(p);
      continue;
    }
    if (p.state === "restored" && (p.restoredAt ?? Infinity) <= savedAt) {
      keep.push(p);
      continue;
    }
    if (p.state === "parked" && !p.unclean && (p.droppedAt ?? Infinity) <= savedAt) {
      keep.push(p);
      continue;
    }
    const { restoredAt: _at, ...rest } = p;
    const next: Parked = { ...rest, state: "parked" };
    keep.push(next);
    stale.push(next);
  }
  return { keep, discard, stale };
}

/** 戻した repo のうち、R2 の物を消してよいもの。残している戻せる退避の全部が、戻した後に保存し始めたものであること */
export function settled(parked: Parked[], backups: Backup[]): Parked[] {
  const usable = backups.filter((b) => !b.broken);
  return parked.filter((p) => p.state === "restored" && p.restoredAt !== undefined && usable.length > 0 && usable.every((b) => b.at > p.restoredAt!));
}

/** その会話か、その根のプロジェクトが分けて置いてあれば、その控え。t3 の画面で作った新しい会話は threads に無いので、根でも引く */
export const parkedFor = (parked: Parked[], a: { threadId?: string; root?: string }) =>
  parked.find((p) => p.state === "parked" && ((a.threadId !== undefined && p.threads.includes(a.threadId)) || (a.root !== undefined && p.root === a.root)));

/** 一覧の答えに、分けて置いてあることと、最後に戻せなかった理由を付ける */
export function markParked(list: Session[], parked: Parked[]): Session[] {
  const held = parked.filter((p) => p.state === "parked");
  if (!held.length) return list;
  return list.map((s) => {
    const p = inMain(s) && !s.gone ? parkedFor(held, { threadId: s.threadId, root: s.root }) : undefined;
    return p ? { ...s, parked: { error: p.error ?? null } } : s;
  });
}

async function sha256Of(body: ReadableStream<Uint8Array>): Promise<string> {
  // DOM の型の crypto には無い。Workers の crypto にだけある
  const digest = new (crypto as unknown as { DigestStream: typeof DigestStream }).DigestStream("SHA-256");
  await body.pipeTo(digest);
  return Array.from(new Uint8Array(await digest.digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

type Kv = Pick<DurableObjectStorage, "get" | "put">;
type Env = { AGENT_CLOUD_SECRET: string; STORAGE: R2Bucket };
type Box = Pick<Container, "parkLook" | "parkPack" | "readParked" | "parkDrop" | "parkRestore">;

export class Parking {
  private readonly restoring = new Map<string, Promise<void>>();

  constructor(
    private readonly kv: Kv,
    private readonly env: Env,
    private readonly container: Box,
    private readonly note: (event: string, data?: Record<string, unknown>) => Promise<void>,
  ) {}

  async list(): Promise<Parked[]> {
    return (await this.kv.get<Parked[]>("parked")) ?? [];
  }
  private async patch(id: string, change: ((p: Parked) => Parked) | null) {
    const now = await this.list();
    await this.kv.put("parked", change === null ? now.filter((x) => x.id !== id) : now.map((x) => (x.id === id ? change(x) : x)));
  }
  private bucket() {
    return createStorage(this.env.STORAGE);
  }
  private async skips(): Promise<Record<string, ParkSkip>> {
    return (await this.kv.get<Record<string, ParkSkip>>("parkSkipped")) ?? {};
  }
  /** 分けられなかった理由を控える。reason が null なら消す。待つ時間を過ぎた控えも一緒に消す */
  private async skip(root: string, reason: string | null) {
    const now = Date.now();
    const next = Object.fromEntries(Object.entries(await this.skips()).filter(([r, s]) => r !== root && now - s.at < PARK_IDLE_MS));
    await this.kv.put("parkSkipped", reason === null ? next : { ...next, [root]: { at: now, reason } });
  }

  /**
   * 止める途中、t3 を止めた後、保存の前に呼ぶ。候補を PARK_PER_STOP 件まで分けて置く。
   * 投げない。分けられなかった repo はホームに残り、今までどおり退避に入る
   */
  async parkIdle(a: { session: string; sessions: Session[]; busy: ReadonlySet<string> }): Promise<void> {
    try {
      // 同じ停止のやり直し。外し終えていない控えを先に片付ける
      for (const p of await this.list()) {
        if (p.session !== a.session) continue;
        if (p.state === "packing") await this.discard(p);
        else if (p.state === "packed" && !(await this.drop(p))) return;
      }
      const until = Date.now() + PARK_BUDGET_MS;
      const rows = new Map(a.sessions.map((s) => [s.threadId, s]));
      const given = { sessions: a.sessions, busy: a.busy, parked: await this.list(), now: Date.now() };
      const idle = parkable(given);
      const todo = parkable({ ...given, skipped: await this.skips() });
      const projects = projectRoots(a.sessions).size;
      if (projects) await this.note("repo-park-checked", { projects, held: given.parked.length, idle: idle.length, waiting: idle.length - todo.length });
      for (const root of todo.slice(0, PARK_PER_STOP)) {
        if (Date.now() > until) break;
        // 先に控える。この repo の途中で止める流れごと切れても、次の停止で同じ repo を試さない
        await this.skip(root, "interrupted");
        const looked = await this.container.parkLook(root);
        const why = looked.ok ? refusal({ looked, sessions: rows, busy: a.busy, now: Date.now() }) : looked.reason;
        if (!looked.ok || why) {
          await this.skip(root, why ?? "unknown");
          await this.note("repo-park-skipped", { repo: repoNameOf(root), reason: why });
          continue;
        }
        if (!(await this.park(root, looked, a.session))) break;
      }
    } catch (e) {
      await this.note("repo-park-failed", { error: message(e) }).catch(() => {});
    }
  }

  /** 1件を分けて置く。R2 かコンテナの失敗で止めたときは false を返し、呼んだ側は次を試さない */
  private async park(root: string, looked: Extract<Looked, { ok: true }>, session: string): Promise<boolean> {
    const repo = repoNameOf(root);
    const at = Date.now();
    const key = toB64(crypto.getRandomValues(new Uint8Array(32)));
    const id = `${new Date(at).toISOString()}-${Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, "0")).join("")}`;
    const entry: Parked = {
      id,
      root,
      paths: looked.paths,
      threads: looked.threads.map((t) => t.id),
      object: `${parkedPrefix}${id}.bin`,
      keyBox: await seal(key, this.env.AGENT_CLOUD_SECRET, "backup-key"),
      size: 0,
      sha256: "",
      bytes: looked.bytes,
      at,
      state: "packing",
      session,
    };
    await this.kv.put("parked", [...(await this.list()), entry]);
    let dropping = false;
    try {
      const packed = await this.container.parkPack(key, looked.paths);
      if (!packed.ok) {
        await this.patch(id, null);
        await this.skip(root, packed.reason);
        await this.note("repo-park-skipped", { repo, reason: packed.reason });
        return true;
      }
      const t0 = Date.now();
      const { readable, writable } = new FixedLengthStream(packed.size);
      const [put] = await Promise.all([this.bucket().put(entry.object, readable), (await this.container.readParked()).pipeTo(writable)]);
      if (put?.size !== packed.size) throw new AppError(msg("backup_size_mismatch", { got: put?.size ?? 0, want: packed.size }));
      // 読み戻して、コンテナがまとめた物と同じ中身かを確かめる。合うまでは、ホームから外さない
      const t1 = Date.now();
      const back = await this.bucket().get(entry.object);
      if (!back) throw new AppError(msg("parked_missing", { repo }));
      const sha256 = await sha256Of(back.body);
      if (back.size !== packed.size || sha256 !== packed.sha256) throw new AppError(msg("parked_verify_failed", { repo }));
      const t2 = Date.now();
      await this.patch(id, (p) => ({ ...p, paths: packed.paths, bytes: packed.bytes, size: packed.size, sha256, state: "packed" }));
      await this.skip(root, null);
      dropping = true;
      if (!(await this.drop({ ...entry, paths: packed.paths }))) return false;
      await this.note("repo-parked", { repo, size: packed.size, bytes: packed.bytes, packMs: packed.ms, putMs: t1 - t0, verifyMs: t2 - t1, dropMs: Date.now() - t2 });
      return true;
    } catch (e) {
      await this.note("repo-park-failed", { repo, error: message(e) }).catch(() => {});
      await this.skip(root, "failed").catch(() => {});
      // 外し始めた後は、R2 の物がただ1つの写しかもしれない。packed の控えは、停止のやり直しか次の起動が片付ける
      if (!dropping) await this.discard(entry).catch(() => {});
      return false;
    }
  }

  /** ホームから外す。外せなければ packed のまま残す。R2 の物は確かめてあるので、次の起動が分けた物として扱う */
  private async drop(p: Parked): Promise<boolean> {
    try {
      await this.container.parkDrop(p.paths);
    } catch (e) {
      await this.note("repo-park-drop-failed", { repo: repoNameOf(p.root), error: message(e) });
      return false;
    }
    await this.patch(p.id, (x) => ({ ...x, state: "parked", droppedAt: Date.now() }));
    return true;
  }

  private async discard(p: Parked) {
    await this.bucket().delete(p.object);
    await this.patch(p.id, null);
  }

  /** 退避を戻した直後、t3 を起こす前に呼ぶ。頼まれていた repo もここで戻す。起動は止めないので、投げない。コンテナか R2 に触ったら true */
  async afterRestore(savedAt: number): Promise<boolean> {
    try {
      const before = await this.list();
      if (!before.length) return false;
      const r = reconcile(before, savedAt);
      const stale = new Set(r.stale.map((p) => p.id));
      // 先に印を付ける。外す途中で切れても、次の起動か戻す前にやり直す
      if (r.discard.length || stale.size) await this.kv.put("parked", r.keep.map((p) => (stale.has(p.id) ? { ...p, unclean: true } : p)));
      for (const p of r.discard) {
        await this.bucket().delete(p.object);
        await this.note("repo-park-discarded", { repo: repoNameOf(p.root) });
      }
      if (stale.size) await this.clean(r.stale).catch((e) => this.note("repo-park-clean-failed", { error: message(e) }));
      const wanted = r.keep.some((p) => p.wanted);
      if (wanted) await this.wanted();
      return r.discard.length > 0 || stale.size > 0 || wanted;
    } catch (e) {
      await this.note("repo-park-reconcile-failed", { error: message(e) }).catch(() => {});
      return true;
    }
  }

  /** 頼まれていた repo を戻す。戻せなかった理由は控えに残る。投げない */
  async wanted(): Promise<void> {
    try {
      for (const p of await this.list()) if (p.wanted && p.state === "parked") await this.unpark(p.id).catch(() => {});
    } catch (e) {
      await this.note("repo-park-reconcile-failed", { error: message(e) }).catch(() => {});
    }
  }

  private async clean(stale: Parked[]) {
    const d = await this.container.parkDrop(stale.flatMap((p) => p.paths));
    const ids = new Set(stale.map((p) => p.id));
    const at = Date.now();
    await this.kv.put(
      "parked",
      (await this.list()).map((p) => {
        if (!ids.has(p.id)) return p;
        const { unclean: _u, ...rest } = p;
        return { ...rest, droppedAt: at };
      }),
    );
    if (d.dropped) await this.note("repo-park-redone", { repos: stale.map((p) => repoNameOf(p.root)), dropped: d.dropped });
  }

  /** 保存の後に呼ぶ。戻した repo の R2 の物を、消してよくなったら消す */
  async afterSave(): Promise<void> {
    try {
      const parked = await this.list();
      if (!parked.some((p) => p.state === "restored")) return;
      for (const p of settled(parked, (await this.kv.get<Backup[]>("backups")) ?? [])) {
        await this.patch(p.id, null);
        await this.bucket().delete(p.object);
      }
    } catch (e) {
      await this.note("repo-park-cleanup-failed", { error: message(e) }).catch(() => {});
    }
  }

  /** 起動の途中に戻すよう頼む。起動が afterRestore で戻す */
  async want(id: string) {
    await this.patch(id, (p) => ({ ...p, wanted: true }));
  }

  /**
   * 分けて置いた repo をホームへ戻す。戻せなければ、理由を控えに残して投げる。R2 の物は消さない。同じ repo を同時に2回戻さない。
   * t3 が動いていてもよい。置き終えるまで clone が無いので、その間の送信は t3 が断るか失敗にする
   */
  unpark(id: string): Promise<void> {
    const running = this.restoring.get(id);
    if (running) return running;
    const p = this.restore(id).finally(() => this.restoring.delete(id));
    this.restoring.set(id, p);
    return p;
  }

  private async restore(id: string) {
    const p = (await this.list()).find((x) => x.id === id);
    if (!p || p.state !== "parked") return;
    const repo = repoNameOf(p.root);
    try {
      if (p.unclean) await this.clean([p]);
      const obj = await this.bucket().get(p.object);
      if (!obj) throw new AppError(msg("parked_missing", { repo }));
      const r = await this.container.parkRestore(obj.body, await open(p.keyBox, this.env.AGENT_CLOUD_SECRET, "backup-key"), p.paths);
      if (!r.ok) throw new AppError(r.reason === "exists" ? msg("parked_exists", { repo, path: r.path ?? "" }) : msg("parked_restore_failed", { repo, reason: r.reason }));
      await this.patch(id, (x) => {
        const { wanted: _w, error: _e, unclean: _u, ...rest } = x;
        return { ...rest, state: "restored", restoredAt: Date.now() };
      });
      await this.note("repo-unparked", { repo, size: r.size, ms: r.ms });
    } catch (e) {
      const error = e instanceof AppError ? e.msg : msg("parked_restore_failed", { repo, reason: textOf(e) });
      await this.patch(id, (x) => {
        const { wanted: _w, ...rest } = x;
        return { ...rest, error };
      });
      await this.note("repo-unpark-failed", { repo, error: message(e) });
      throw new AppError(error);
    }
  }
}
