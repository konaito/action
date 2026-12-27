// コンテナの park.mjs が、使っていない repo を包み、外し、戻すこと（#3）。包まないものと、失敗した回にホームを変えないこと
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = join(import.meta.dir, "..");
// 1つの試験が git、tar、bun を何十回も起こす。amd64 をエミュレーションで動かす機械では、既定の5秒を超えた
setDefaultTimeout(60_000);
// git は worktree の場所を、symlink を解いた形で持つ。macOS の一時ディレクトリは symlink の下にある
const dir = realpathSync(mkdtempSync(join(tmpdir(), "action-park-")));
afterAll(() => {
  Bun.spawnSync(["chmod", "-R", "u+rwx", dir]);
  rmSync(dir, { recursive: true, force: true });
});
const gnuTar = Bun.spawnSync(["tar", "--version"]).stdout.toString().includes("GNU tar");
if (!gnuTar && process.env.CI) throw new Error("GNU tar is required in CI");
const asRoot = process.getuid?.() === 0;
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", COPYFILE_DISABLE: "1" };
const key = randomBytes(32);
const keyed = (k: Buffer) => ({ AGENT_CLOUD_BACKUP_KEY: k.toString("base64") });
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const recordOf = (path: string) => `.claude/projects/${path.replace(/[^a-zA-Z0-9]/g, "-")}`;
const T = (s: number) => new Date(Date.UTC(2026, 11, 1, 0, 0, s)).toISOString();

function git(...args: string[]) {
  const r = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { env });
  expect(r.exitCode, r.stderr.toString()).toBe(0);
  return r.stdout.toString();
}
function put(base: string, files: Record<string, string>) {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(base, path)), { recursive: true });
    writeFileSync(join(base, path), body);
  }
}
function repo(path: string) {
  mkdirSync(path, { recursive: true });
  git("init", "-q", "-b", "main", path);
  put(path, { ".gitignore": ".env\nnode_modules\n", "a.txt": "a\n" });
  git("-C", path, "add", ".");
  git("-C", path, "commit", "-q", "-m", "a");
  git("-C", path, "update-ref", "refs/remotes/origin/main", "HEAD");
}

type Thread = { id: string; project: string; at: string; deleted?: boolean; lineage?: unknown; payload?: string; runs?: string[] };
/** t3 0.1.16 の表と列。本物の DB の定義から写した */
function db(home: string, projects: [id: string, root: string, deleted?: boolean][], threads: Thread[]) {
  const file = join(home, ".t3/userdata/statev2.sqlite");
  mkdirSync(dirname(file), { recursive: true });
  rmSync(file, { force: true });
  const d = new DatabaseSync(file);
  d.exec(`CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace_root TEXT NOT NULL, scripts_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
    CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL, default_provider TEXT NOT NULL, runtime_mode TEXT NOT NULL, interaction_mode TEXT NOT NULL, active_provider_thread_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived_at TEXT, deleted_at TEXT, payload_json TEXT NOT NULL, provider_instance_id TEXT, fork_run_ids_json TEXT);
    CREATE TABLE orchestration_v2_projection_runs (run_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, ordinal INTEGER NOT NULL, provider TEXT NOT NULL, provider_thread_id TEXT, status TEXT NOT NULL, requested_at TEXT NOT NULL, completed_at TEXT, payload_json TEXT NOT NULL, provider_instance_id TEXT);`);
  for (const [id, at, deleted] of projects) d.prepare("INSERT INTO projection_projects VALUES (?, 'p', ?, '[]', ?, ?, ?)").run(id, at, T(0), T(0), deleted ? T(0) : null);
  for (const t of threads) {
    d.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, 't', 'claudeAgent', 'full-access', 'default', NULL, ?, ?, NULL, ?, ?, 'claudeAgent', NULL)").run(t.id, t.project, T(0), t.at, t.deleted ? t.at : null, t.payload ?? JSON.stringify({ id: t.id, lineage: t.lineage ?? { parentThreadId: null, relationshipToParent: null, rootThreadId: t.id } }));
    (t.runs ?? ["completed"]).forEach((status, i) => d.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, ?, 'claudeAgent', NULL, ?, ?, NULL, '{}', 'claudeAgent')").run(`${t.id}:${i}`, t.id, i, status, T(0)));
  }
  d.close();
}

type World = { home: string; run: string; clone: string; wt: string; other: string };
let n = 0;
/** clone と worktree が1つずつ。worktree には、コミットしていない変更、push していないコミット、stash、無視されたファイルがある。other は別の clone */
function world(): World {
  const home = join(dir, `w${n++}`, "home");
  const w = { home, run: join(home, "../run"), clone: join(home, "work/octo/app"), wt: join(home, ".t3/worktrees/app/w"), other: join(home, "work/octo/app2") };
  mkdirSync(w.run, { recursive: true });
  for (const [clone, wt] of [[w.clone, w.wt], [w.other, join(home, ".t3/worktrees/app2/w")]] as const) {
    repo(clone);
    git("-C", clone, "worktree", "add", "-q", wt, "-b", "w", "origin/main");
    put(home, { [`${recordOf(clone)}/s.jsonl`]: "{}\n", [`${recordOf(wt)}/s.jsonl`]: "{}\n" });
  }
  put(w.wt, { "a.txt": "stashed\n" });
  git("-C", w.wt, "stash", "-q");
  put(w.wt, { "b.txt": "b\n" });
  git("-C", w.wt, "add", "b.txt");
  git("-C", w.wt, "commit", "-q", "-m", "not pushed");
  put(w.wt, { "a.txt": "changed\n", ".env": "A=1\n", "node_modules/x/index.js": "1\n" });
  put(home, { ".gitconfig": "[user]\n\tname = t\n", ".t3/userdata/settings.json": "{}" });
  db(home, [["p-app", w.clone], ["p-app2", w.other]], [{ id: "a", project: "p-app", at: T(1) }, { id: "b", project: "p-app2", at: T(2) }]);
  return w;
}

function park(w: { home: string; run: string }, args: string[], more: Record<string, string> = {}) {
  const r = Bun.spawnSync([process.execPath, join(root, "container/park.mjs"), ...args], { env: { ...env, ...more, AGENT_CLOUD_HOME: w.home, AGENT_CLOUD_RUN: w.run } });
  const text = r.stdout.toString();
  return { code: r.exitCode, err: r.stderr.toString(), out: text ? JSON.parse(text) : null };
}
function pathsOf(w: World): string[] {
  const r = park(w, ["look", w.clone]);
  expect(r).toMatchObject({ code: 0, err: "", out: { ok: true } });
  return r.out.paths;
}

type Seen = Record<string, string>;
/** 名前、種類、権限、中身。読めない権限のものは、開けて読んでから権限を戻す */
function snapshot(base: string): Seen {
  const seen: Seen = {};
  const walk = (rel: string) => {
    const path = join(base, rel);
    const at = lstatSync(path);
    const mode = at.mode & 0o7777;
    if (at.isSymbolicLink()) return void (seen[rel] = `link ${readlinkSync(path)}`);
    if (!at.isDirectory() && !at.isFile()) return void (seen[rel] = "other");
    chmodSync(path, mode | 0o700);
    if (at.isDirectory()) {
      seen[rel] = `dir ${mode.toString(8)}`;
      for (const x of readdirSync(path)) walk(join(rel, x));
    } else seen[rel] = `file ${mode.toString(8)} ${sha(readFileSync(path))}`;
    chmodSync(path, mode);
  };
  walk("");
  return seen;
}
const under = (paths: string[]) => (k: string) => paths.some((p) => k === p || k.startsWith(`${p}/`));
const pick = (s: Seen, keep: (k: string) => boolean) => Object.fromEntries(Object.entries(s).filter(([k]) => keep(k)));
function withMode<R>(path: string, mode: number, f: () => R): R {
  const was = lstatSync(path).mode & 0o7777;
  chmodSync(path, mode);
  try {
    return f();
  } finally {
    chmodSync(path, was);
  }
}

type Parked = { w: World; paths: string[]; bin: Buffer; before: Seen; after: Seen };
function parked(): Parked {
  const w = world();
  const before = snapshot(w.home);
  const paths = pathsOf(w);
  expect(park(w, ["pack", ...paths], keyed(key))).toMatchObject({ code: 0, err: "", out: { ok: true } });
  const bin = readFileSync(join(w.run, "park.bin"));
  expect(park(w, ["drop", ...paths])).toEqual({ code: 0, err: "", out: { dropped: paths.length, missing: 0 } });
  return { w, paths, bin, before, after: snapshot(w.home) };
}
function restore(p: Parked, body: Buffer, paths = p.paths, k = key) {
  writeFileSync(join(p.w.run, "park-in.bin"), body);
  const r = park(p.w, ["restore", ...paths], keyed(k));
  expect(existsSync(join(p.w.run, "park-in.bin"))).toBe(false);
  return r;
}
const flip = (b: Buffer, at: number) => {
  const c = Buffer.from(b);
  c[at]! ^= 1;
  return c;
};

test("look、pack、drop、restore の順に流すと、clone、worktree、記録が同じ中身で戻り、worktree で git が通る", () => {
  const w = world();
  const before = snapshot(w.home);
  const seen = park(w, ["look", w.clone]);
  expect(seen).toMatchObject({ code: 0, err: "" });
  const paths: string[] = seen.out.paths;
  expect(paths).toEqual(["work/octo/app", ".t3/worktrees/app/w", recordOf(w.clone), recordOf(w.wt)]);
  expect(seen.out).toEqual({ ok: true, paths, bytes: expect.any(Number), threads: [{ id: "a", updatedAt: Date.parse(T(1)), active: false }] });

  const packed = park(w, ["pack", ...paths], keyed(key));
  expect(packed).toMatchObject({ code: 0, err: "" });
  const bin = readFileSync(join(w.run, "park.bin"));
  expect(packed.out).toEqual({ ok: true, path: join(w.run, "park.bin"), size: bin.length, ms: expect.any(Number), paths, bytes: seen.out.bytes, sha256: sha(bin) });
  expect(seen.out.bytes).toBeGreaterThan(bin.length >> 4);
  expect(readdirSync(w.run)).toEqual(["park.bin"]);

  expect(park(w, ["drop", ...paths])).toEqual({ code: 0, err: "", out: { dropped: 4, missing: 0 } });
  expect(snapshot(w.home)).toEqual(pick(before, (k) => !under(paths)(k)));

  // state.mjs の restore が動けば、restore.bin が消える
  writeFileSync(join(w.run, "restore.bin"), bin);
  writeFileSync(join(w.run, "park-in.bin"), bin);
  expect(park(w, ["restore", ...paths], keyed(key))).toEqual({ code: 0, err: "", out: { ok: true, ms: expect.any(Number), checkMs: expect.any(Number), size: bin.length } });
  expect(readdirSync(w.run).sort()).toEqual(["park.bin", "restore.bin"]);
  expect(snapshot(w.home)).toEqual(before);

  expect(git("-C", w.wt, "status", "--porcelain")).toBe(" M a.txt\n");
  expect(git("-C", w.wt, "log", "--format=%s", "origin/main..HEAD")).toBe("not pushed\n");
  expect(git("-C", w.wt, "stash", "list").split("\n").filter(Boolean)).toHaveLength(1);
  expect(readFileSync(join(w.wt, ".env"), "utf8")).toBe("A=1\n");
  expect(git("-C", w.wt, "stash", "show", "-p")).toContain("+stashed");
  expect(git("-C", w.clone, "worktree", "list", "--porcelain")).toContain(`worktree ${w.wt}\n`);
});

// 戻した物に持ち主の読む権限が付くのは、退避（state.mjs の save）と同じ（docs/03 の「Workerのコマンドからcapabilityを外す」）
test.skipIf(!gnuTar || asRoot)("chmod 000 のファイルとディレクトリも包む。包んだ後のホームの権限は元のままで、戻した物には持ち主の読む権限が付く", () => {
  const w = world();
  put(w.wt, { "secret.txt": "s\n", "locked/in.txt": "in\n" });
  chmodSync(join(w.wt, "secret.txt"), 0);
  chmodSync(join(w.wt, "locked"), 0);
  const before = snapshot(w.home);
  const paths = pathsOf(w);
  expect(park(w, ["pack", ...paths], keyed(key))).toMatchObject({ code: 0, err: "" });
  expect(snapshot(w.home)).toEqual(before);
  const bin = readFileSync(join(w.run, "park.bin"));
  expect(park(w, ["drop", ...paths])).toEqual({ code: 0, err: "", out: { dropped: 4, missing: 0 } });
  expect(readdirSync(w.home).filter((x) => x.startsWith(".agent-cloud-park"))).toEqual([]);
  writeFileSync(join(w.run, "park-in.bin"), bin);
  expect(park(w, ["restore", ...paths], keyed(key))).toMatchObject({ code: 0, err: "", out: { ok: true } });
  const secret = ".t3/worktrees/app/w/secret.txt";
  const locked = ".t3/worktrees/app/w/locked";
  expect(before[secret]).toStartWith("file 0 ");
  expect(before[locked]).toBe("dir 0");
  expect(snapshot(w.home)).toEqual({ ...before, [secret]: before[secret]!.replace("file 0 ", "file 400 "), [locked]: "dir 500" });
});

test("look と pack はホームを変えない。look は子の会話と fork を返し、消した会話とほかの repo の会話を返さない", () => {
  const w = world();
  db(
    w.home,
    [["p-app", w.clone], ["p-old", w.clone, true], ["p-app2", w.other]],
    [
      { id: "root", project: "p-app", at: T(1) },
      { id: "fork", project: "p-app", at: T(2), lineage: { parentThreadId: "root", relationshipToParent: "fork", rootThreadId: "root" } },
      { id: "sub", project: "p-else", at: T(3), lineage: { parentThreadId: "root", relationshipToParent: "subagent", rootThreadId: "root" } },
      { id: "sub-of-fork", project: "p-else", at: T(4), lineage: { parentThreadId: "fork", relationshipToParent: "subagent", rootThreadId: null } },
      { id: "deleted", project: "p-app", at: T(5), deleted: true },
      { id: "running", project: "p-app", at: T(6), runs: ["completed", "running"] },
      { id: "waiting", project: "p-app", at: T(7), runs: ["waiting"] },
      { id: "done", project: "p-app", at: T(8), runs: ["completed", "failed", "interrupted"] },
      { id: "old-project", project: "p-old", at: T(9) },
      { id: "other", project: "p-app2", at: T(10), runs: ["running"] },
      { id: "broken", project: "p-app", at: T(11), payload: "not json" },
    ],
  );
  const before = snapshot(w.home);
  const seen = park(w, ["look", w.clone]);
  expect(seen).toMatchObject({ code: 0, err: "" });
  const at = (id: string, s: number, active = false) => ({ id, updatedAt: Date.parse(T(s)), active });
  expect(seen.out.threads).toEqual([at("broken", 11), at("done", 8), at("fork", 2), at("old-project", 9), at("root", 1), at("running", 6, true), at("sub", 3), at("sub-of-fork", 4), at("waiting", 7, true)]);
  expect(snapshot(w.home)).toEqual(before);
  expect(park(w, ["pack", ...seen.out.paths], keyed(key))).toMatchObject({ code: 0, err: "", out: { ok: true } });
  expect(snapshot(w.home)).toEqual(before);
});

test("look は、work の外、無い場所、clone でない場所、worktree が決めた場所の外にある clone を、理由を返して断る", () => {
  const w = world();
  const reason = (path: string) => {
    const r = park(w, ["look", path]);
    expect(r).toMatchObject({ code: 0, err: "" });
    return r.out;
  };
  const no = (r: string) => ({ ok: false, reason: r });
  symlinkSync(w.clone, join(w.home, "work/octo/link"));
  symlinkSync(join(w.home, "work/octo"), join(w.home, "work/alias"));
  for (const path of [w.wt, join(w.home, ".claude"), join(w.home, "work"), `${w.home}/work/octo/../octo/app`, `${w.home}/work/../work/octo/app`, `${w.clone}/`, "/", "work/octo/app", join(w.home, "work/octo/link"), join(w.home, "work/alias/app")]) expect(reason(path)).toEqual(no("outside"));
  expect(reason(join(w.home, "work/octo/none"))).toEqual(no("missing"));
  mkdirSync(join(w.home, "work/octo/plain"));
  expect(reason(join(w.home, "work/octo/plain"))).toEqual(no("not-a-clone"));
  expect(reason(join(w.home, "work/octo"))).toEqual(no("not-a-clone"));

  git("-C", w.clone, "worktree", "add", "-q", join(w.home, ".t3/worktrees/app/gone"), "-b", "gone", "origin/main");
  rmSync(join(w.home, ".t3/worktrees/app/gone"), { recursive: true });
  expect(reason(w.clone)).toMatchObject({ ok: true, paths: ["work/octo/app", ".t3/worktrees/app/w", recordOf(w.clone), recordOf(w.wt)] });

  const outside = join(w.home, "work/octo/app-wt");
  git("-C", w.other, "worktree", "add", "-q", outside, "-b", "out", "origin/main");
  expect(reason(w.other)).toEqual(no("worktree-outside"));
  expect(reason(outside)).toEqual(no("not-a-clone"));

  writeFileSync(join(w.home, ".t3/userdata/statev2.sqlite"), "not a database");
  expect(reason(w.clone)).toEqual(no("no-db"));
  rmSync(join(w.home, ".t3/userdata/statev2.sqlite"));
  expect(reason(w.clone)).toEqual(no("no-db"));
});

test("名前の似た記録と別の clone は、包まない。包んだファイルは退避と同じ形で、state.mjs の restore で開ける", () => {
  const w = world();
  const before = snapshot(w.home);
  const paths = pathsOf(w);
  expect(recordOf(w.other)).toStartWith(recordOf(w.clone));
  expect(paths.filter((p) => p.includes("app2"))).toEqual([]);
  expect(park(w, ["pack", ...paths], keyed(key))).toMatchObject({ code: 0, err: "" });

  const to = { home: join(w.home, "../opened"), run: join(w.home, "../opened-run") };
  mkdirSync(to.home);
  mkdirSync(to.run);
  writeFileSync(join(to.run, "restore.bin"), readFileSync(join(w.run, "park.bin")));
  const r = Bun.spawnSync([process.execPath, join(root, "container/state.mjs"), "restore"], { env: { ...env, ...keyed(key), AGENT_CLOUD_HOME: to.home, AGENT_CLOUD_RUN: to.run } });
  expect(r.stderr.toString() + r.exitCode).toBe("0");
  const opened = snapshot(to.home);
  expect(pick(opened, under(paths))).toEqual(pick(before, under(paths)));
  expect(Object.keys(opened).filter((k) => !under(paths)(k) && !paths.some((p) => p.startsWith(`${k}/`)))).toEqual([""]);
});

test("pack と restore は、git と T3 Code の DB が無くても動く", () => {
  const w = world();
  const paths = pathsOf(w);
  rmSync(join(w.home, ".t3/userdata/statev2.sqlite"));
  const before = snapshot(w.home);
  const bin = join(w.home, "../bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), `#!/bin/sh\ntouch "${bin}/called"\nexit 1\n`);
  chmodSync(join(bin, "git"), 0o755);
  const more = { ...keyed(key), PATH: `${bin}:${process.env.PATH}` };
  expect(park(w, ["pack", ...paths], more)).toMatchObject({ code: 0, err: "", out: { ok: true } });
  expect(park(w, ["drop", ...paths], more)).toMatchObject({ code: 0, err: "" });
  writeFileSync(join(w.run, "park-in.bin"), readFileSync(join(w.run, "park.bin")));
  expect(park(w, ["restore", ...paths], more)).toMatchObject({ code: 0, err: "", out: { ok: true } });
  expect(snapshot(w.home)).toEqual(before);
  expect(existsSync(join(bin, "called"))).toBe(false);
});

test("pack は、無いパスがあれば包まずに理由を返す", () => {
  const w = world();
  const paths = pathsOf(w);
  writeFileSync(join(w.run, "park.bin"), "old");
  expect(park(w, ["pack", ...paths, "work/octo/none"], keyed(key))).toEqual({ code: 0, err: "", out: { ok: false, reason: "missing" } });
  expect(readdirSync(w.run)).toEqual([]);
  const bad = park(w, ["pack", ...paths], keyed(randomBytes(8)));
  expect(bad).toMatchObject({ code: 1, out: null });
  expect(readdirSync(w.run)).toEqual([]);
});

const shared = world();
const sharedPaths = pathsOf(shared);
const NOT_ALLOWED: [string, string[]][] = [
  ["決めた場所の外", [".gitconfig"]],
  ["決めた場所の外のディレクトリ", [".t3/userdata"]],
  ["..", ["work/../.t3/userdata"]],
  ["最後の ..", ["work/octo/.."]],
  ["接頭辞そのもの", ["work"]],
  ["接頭辞と /", ["work/"]],
  ["worktree の置き場そのもの", [".t3/worktrees"]],
  ["記録の置き場そのもの", [".claude/projects/"]],
  ["空の要素", ["work//"]],
  ["途中の空の要素", ["work//octo/app2"]],
  [".", ["work/./octo/app2"]],
  ["絶対パス", [shared.other]],
  ["ほかのパスの中のパス", ["work/octo/app/a.txt"]],
  ["同じパス", ["work/octo/app"]],
  ["symlink の先", ["work/alias/app2"]],
];
test.each(NOT_ALLOWED)("drop と pack と restore は、受けないパス（%s）が1つでもあれば、何も外さず、包まず、置かない", (_, more) => {
  if (!existsSync(join(shared.home, "work/alias"))) symlinkSync(join(shared.home, "work/octo"), join(shared.home, "work/alias"));
  const before = snapshot(shared.home);
  for (const cmd of ["drop", "pack", "restore"]) {
    writeFileSync(join(shared.run, "park-in.bin"), "x");
    const r = park(shared, [cmd, ...sharedPaths, ...more], keyed(key));
    expect(r).toMatchObject({ code: 1, out: null });
    expect(r.err).toContain("path is");
    expect(readdirSync(shared.run)).toEqual(cmd === "restore" ? [] : ["park-in.bin"]);
  }
  expect(park(shared, ["drop"]).code).toBe(1);
  expect(snapshot(shared.home)).toEqual(before);
});

test("drop は、無いパスを数えて飛ばし、前の回の残りを消してから始める", () => {
  const w = world();
  const paths = pathsOf(w);
  const before = snapshot(w.home);
  put(w.home, { ".agent-cloud-park-trash/0/old.txt": "old", ".agent-cloud-park-stage/work/old.txt": "old" });
  expect(park(w, ["drop", ...paths, "work/octo/none", ".t3/worktrees/none/x"])).toEqual({ code: 0, err: "", out: { dropped: 4, missing: 2 } });
  expect(snapshot(w.home)).toEqual(pick(before, (k) => !under(paths)(k)));
});

test.skipIf(asRoot)("drop は、途中で失敗したら、外した分を元に戻す", () => {
  const w = world();
  const paths = pathsOf(w);
  const before = snapshot(w.home);
  const r = withMode(join(w.home, ".claude/projects"), 0o555, () => park(w, ["drop", ...paths]));
  expect(r).toMatchObject({ code: 1, out: null });
  expect(r.err).toContain(recordOf(w.clone));
  expect(snapshot(w.home)).toEqual(before);
});

let fixed: Parked | undefined;
const once = () => (fixed ??= parked());

test("restore は、置き先に物があると1つも置かず、どのパスかを返す", () => {
  const p = once();
  for (const taken of [p.paths[0]!, p.paths[3]!]) {
    put(p.w.home, { [`${taken}/mine.txt`]: "mine" });
    const now = snapshot(p.w.home);
    expect(restore(p, p.bin)).toEqual({ code: 0, err: "", out: { ok: false, reason: "exists", path: taken } });
    expect(snapshot(p.w.home)).toEqual(now);
    rmSync(join(p.w.home, taken), { recursive: true });
    expect(snapshot(p.w.home)).toEqual(p.after);
  }
  writeFileSync(join(p.w.home, p.paths[1]!), "a file");
  expect(restore(p, p.bin)).toMatchObject({ code: 0, out: { ok: false, reason: "exists", path: p.paths[1] } });
  rmSync(join(p.w.home, p.paths[1]!));
  expect(snapshot(p.w.home)).toEqual(p.after);
});

test.each([
  ["鍵が違う", (b: Buffer) => b, randomBytes(32)],
  ["先頭の1バイトが違う", (b: Buffer) => flip(b, 20), key],
  ["途中の1バイトが違う", (b: Buffer) => flip(b, b.length >> 1), key],
  ["認証タグが違う", (b: Buffer) => flip(b, b.length - 1), key],
  ["半分で切れた", (b: Buffer) => b.subarray(0, b.length >> 1), key],
  ["最後の1バイトが無い", (b: Buffer) => b.subarray(0, b.length - 1), key],
  ["短すぎる", (b: Buffer) => b.subarray(0, 28), key],
] as const)("restore は、開けないファイル（%s）でホームを変えずに落ちる", (_, broken, k) => {
  const p = once();
  expect(restore(p, broken(p.bin), p.paths, k)).toMatchObject({ code: 1, out: null });
  expect(snapshot(p.w.home)).toEqual(p.after);
});

test("restore は、渡したパスと中身が合わないファイルを置かない", () => {
  const p = once();
  for (const paths of [p.paths.slice(0, 1), p.paths.slice(1), [...p.paths, "work/octo/none"]]) {
    const r = restore(p, p.bin, paths);
    expect(r).toMatchObject({ code: 1, out: null });
    expect(r.err).toContain("does not match the paths");
    expect(snapshot(p.w.home)).toEqual(p.after);
  }
});

test.skipIf(asRoot)("restore は、記録、worktree、clone の順に置き、途中で失敗したら置いた分を戻す。clone はホームに残らない", () => {
  const p = once();
  const at = (rel: string) => join(p.w.home, rel);
  const first = withMode(at(".claude/projects"), 0o555, () => withMode(at(".t3/worktrees/app"), 0o555, () => withMode(at("work/octo"), 0o555, () => restore(p, p.bin))));
  expect(first).toMatchObject({ code: 1, out: null });
  expect(first.err).toContain(".claude/projects/");
  expect(snapshot(p.w.home)).toEqual(p.after);
  const second = withMode(at(".t3/worktrees/app"), 0o555, () => withMode(at("work/octo"), 0o555, () => restore(p, p.bin)));
  expect(second).toMatchObject({ code: 1, out: null });
  expect(second.err).toContain(".t3/worktrees/app/w");
  expect(second.err).not.toContain("work/octo/app");
  expect(existsSync(at("work/octo/app"))).toBe(false);
  expect(snapshot(p.w.home)).toEqual(p.after);
});

test("restore は、空のディレクトリを置き換え、前の回の残りを消してから始める", () => {
  const p = once();
  mkdirSync(join(p.w.home, p.paths[0]!));
  mkdirSync(join(p.w.home, p.paths[1]!));
  put(p.w.home, { ".agent-cloud-park-trash/0/old.txt": "old", ".agent-cloud-park-stage/work/octo/app/old.txt": "old" });
  expect(restore(p, p.bin)).toMatchObject({ code: 0, err: "", out: { ok: true, size: p.bin.length } });
  expect(snapshot(p.w.home)).toEqual(p.before);
  fixed = undefined;
});
