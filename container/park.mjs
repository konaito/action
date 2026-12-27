// 使っていない repo を、main の退避から分けて置くための台本（#3）。Worker の Durable Object が exec で呼び、結果を標準出力の JSON 1行で読む。
//   node park.mjs look <clone の絶対パス>   包むもの（clone、その worktree、Claude Code の記録）の相対パス、大きさ、その repo の会話。読むだけ
//   node park.mjs pack <相対パス>...        渡したパスを1つの暗号化したファイルにまとめる（/tmp/agent-cloud/park.bin）。形は state.mjs の save と同じ
//   node park.mjs drop <相対パス>...        渡したパスをホームから外す。全部外すか、1つも外さない
//   node park.mjs restore <相対パス>...     /tmp/agent-cloud/park-in.bin を復号し、渡したパスへ戻す。ホームにあるものは上書きしない
// 相対パスはホームから見たパスで、work/、.t3/worktrees/、.claude/projects/ の下だけを受ける。
// pack と restore の鍵は AGENT_CLOUD_BACKUP_KEY で受ける。鍵を受ける命令では、git も T3 Code の DB も触らない。
// Worker は鍵を渡す命令を、会話が書き換えられるコードを動かさない命令として流す（lib/exec-caps.ts、docs/03）。
import { createHash } from "node:crypto";
import { createReadStream, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { repoGit } from "./repo-git.mjs";
import { checkSealed, key, loosen, packTo } from "./state.mjs";

const HOME = process.env.AGENT_CLOUD_HOME ?? "/home/node";
const RUN = process.env.AGENT_CLOUD_RUN ?? "/tmp/agent-cloud";
const DB = `${HOME}/.t3/userdata/statev2.sqlite`;
const RECORDS = ".claude/projects";
const WORKTREES = ".t3/worktrees";
const WORK = "work";
/** restore が置く順。clone が無い間は T3 Code が続きを断るか失敗にするので、途中で止まっても、記録の無い clone で新しい会話が始まらない */
const PLACES = [RECORDS, WORKTREES, WORK];
const TRASH = `${HOME}/.agent-cloud-park-trash`;
const STAGE = `${HOME}/.agent-cloud-park-stage`;
/** state.mjs の turns() が active と waiting に数える状態 */
const BUSY = ["preparing", "queued", "starting", "running", "waiting"];

const out = (v) => process.stdout.write(JSON.stringify(v) + "\n");
const no = (reason, more = {}) => ({ ok: false, reason, ...more });
const entry = (path) => {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
};

function placeOf(rel) {
  if (typeof rel !== "string" || rel.split("/").some((x) => !x || x === "." || x === "..")) return null;
  return PLACES.find((p) => rel.startsWith(`${p}/`)) ?? null;
}

/** 途中の要素が symlink だと、受ける場所の外の物を包み、外し、置くことになる */
function direct(rel) {
  let at = dirname(rel);
  while (at !== "." && !existsSync(join(HOME, at))) at = dirname(at);
  return realpathSync(join(HOME, at)) === join(realpathSync(HOME), at);
}

function checked(paths) {
  if (!paths.length) throw new Error("no path was given");
  paths.forEach((p, at) => {
    if (!placeOf(p) || !direct(p)) throw new Error(`path is not allowed: ${p}`);
    if (paths.some((q, i) => i !== at && (q === p || p.startsWith(`${q}/`)))) throw new Error(`path is inside another path: ${p}`);
  });
}

function sizeOf(path) {
  const at = entry(path);
  if (!at) return 0;
  if (!at.isDirectory()) return at.size;
  let names = [];
  try {
    names = readdirSync(path);
  } catch {}
  return names.reduce((n, x) => n + sizeOf(`${path}/${x}`), 0);
}

const lineage = (k) => `CASE WHEN json_valid(t.payload_json) THEN json_extract(t.payload_json, '$.lineage.${k}') END`;
/**
 * プロジェクトの根が root の会話。t3 0.1.16 の CLI では子の会話と fork を作れず、親と同じ project_id を持つかを本物の DB で見られていないので、
 * lineage でもたどる。消したプロジェクトの会話も、会話が消されていなければ入れる
 */
function threadsOf(root) {
  if (!existsSync(DB)) return null;
  let db;
  try {
    db = new DatabaseSync(DB, { readOnly: true, timeout: 3000 });
    return db
      .prepare(
        `WITH RECURSIVE own(id) AS (
           SELECT thread_id FROM orchestration_v2_projection_threads WHERE project_id IN (SELECT project_id FROM projection_projects WHERE workspace_root = ?)
           UNION
           SELECT t.thread_id FROM orchestration_v2_projection_threads t JOIN own ON own.id IN (${lineage("parentThreadId")}, ${lineage("rootThreadId")})
         )
         SELECT t.thread_id AS id, t.updated_at AS at,
           EXISTS (SELECT 1 FROM orchestration_v2_projection_runs r WHERE r.thread_id = t.thread_id AND r.status IN (${BUSY.map(() => "?").join()})) AS active
         FROM orchestration_v2_projection_threads t WHERE t.thread_id IN (SELECT id FROM own) AND t.deleted_at IS NULL ORDER BY t.thread_id`,
      )
      .all(root, ...BUSY)
      .map((r) => ({ id: r.id, updatedAt: Date.parse(r.at), active: Boolean(r.active) }));
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

function look(root) {
  const rel = typeof root === "string" && root.startsWith(`${HOME}/`) ? root.slice(HOME.length + 1) : "";
  if (placeOf(rel) !== WORK) return no("outside");
  const top = entry(root);
  if (!top) return no("missing");
  if (top.isSymbolicLink() || !direct(rel)) return no("outside");
  if (!entry(`${root}/.git`)?.isDirectory()) return no("not-a-clone");
  let listed;
  try {
    listed = repoGit(["-C", root])(["worktree", "list", "--porcelain", "-z"]);
  } catch {
    return no("not-a-clone");
  }
  const worktrees = [];
  for (const line of listed.split("\0")) {
    if (!line.startsWith("worktree ")) continue;
    const path = line.slice("worktree ".length);
    const at = entry(path);
    if (path === root || !at) continue;
    const inside = path.startsWith(`${HOME}/`) ? path.slice(HOME.length + 1) : "";
    if (placeOf(inside) !== WORKTREES || !at.isDirectory() || !direct(inside)) return no("worktree-outside");
    worktrees.push(inside);
  }
  const records = [root, ...worktrees.map((x) => `${HOME}/${x}`)].map((x) => `${RECORDS}/${x.replace(/[^a-zA-Z0-9]/g, "-")}`).filter((x) => entry(`${HOME}/${x}`)?.isDirectory());
  const paths = [rel, ...new Set([...worktrees, ...records])].filter((p, _, all) => !all.some((q) => p.startsWith(`${q}/`)));
  const threads = threadsOf(root);
  if (!threads) return no("no-db");
  return { ok: true, paths, bytes: paths.reduce((n, p) => n + sizeOf(`${HOME}/${p}`), 0), threads };
}

async function sha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function pack(paths) {
  const t0 = Date.now();
  checked(paths);
  const bin = `${RUN}/park.bin`;
  const tmp = `${RUN}/park.tmp`;
  rmSync(bin, { force: true });
  if (paths.some((p) => !entry(`${HOME}/${p}`))) return no("missing");
  try {
    await packTo(["-cf", "-", "-C", HOME, ...paths], tmp, key(), paths);
    renameSync(tmp, bin);
  } finally {
    rmSync(tmp, { force: true });
  }
  const digest = await sha256(bin);
  return { ok: true, path: bin, size: statSync(bin).size, ms: Date.now() - t0, paths, bytes: paths.reduce((n, p) => n + sizeOf(`${HOME}/${p}`), 0), sha256: digest };
}

/** 会話が書けなくしたディレクトリは、権限を足さないと中を消せない */
function remove(dir) {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    loosen([dir], 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
}

function discard(dir) {
  try {
    remove(dir);
  } catch {}
}

/** 戻せなかった数を返す */
function back(moves) {
  let stuck = 0;
  for (const [from, to] of [...moves].reverse())
    try {
      renameSync(to, from);
    } catch {
      stuck++;
    }
  return stuck;
}

function drop(paths) {
  checked(paths);
  for (const dir of [TRASH, STAGE]) remove(dir);
  mkdirSync(TRASH);
  const moved = [];
  let missing = 0;
  try {
    for (const p of paths) {
      const from = `${HOME}/${p}`;
      if (!entry(from)) {
        missing++;
        continue;
      }
      const to = `${TRASH}/${moved.length}`;
      renameSync(from, to);
      moved.push([from, to]);
    }
  } catch (e) {
    if (!back(moved)) discard(TRASH);
    throw e;
  }
  discard(TRASH);
  return { dropped: moved.length, missing };
}

const vacant = (path) => {
  const at = entry(path);
  if (!at) return true;
  try {
    return at.isDirectory() && !readdirSync(path).length;
  } catch {
    return false;
  }
};

function foreign(dir, rel, paths) {
  for (const name of readdirSync(dir)) {
    const at = rel ? `${rel}/${name}` : name;
    if (paths.includes(at)) continue;
    if (!paths.some((p) => p.startsWith(`${at}/`)) || !lstatSync(`${dir}/${name}`).isDirectory()) return at;
    const inner = foreign(`${dir}/${name}`, at, paths);
    if (inner) return inner;
  }
  return null;
}

async function restore(paths) {
  const t0 = Date.now();
  const file = `${RUN}/park-in.bin`;
  try {
    checked(paths);
    for (const dir of [TRASH, STAGE]) remove(dir);
    const { size, checkMs, unpack } = await checkSealed(file, STAGE);
    const taken = paths.find((p) => !vacant(`${HOME}/${p}`));
    if (taken) return no("exists", { path: taken });
    mkdirSync(STAGE);
    await unpack();
    const odd = paths.find((p) => !entry(`${STAGE}/${p}`)) ?? foreign(STAGE, "", paths);
    if (odd) throw new Error(`the parked file does not match the paths: ${odd}`);
    const placed = [];
    const emptied = [];
    try {
      for (const p of [...paths].sort((a, b) => PLACES.indexOf(placeOf(a)) - PLACES.indexOf(placeOf(b)))) {
        const to = `${HOME}/${p}`;
        mkdirSync(dirname(to), { recursive: true });
        if (entry(to)) {
          rmdirSync(to);
          emptied.push(to);
        }
        renameSync(`${STAGE}/${p}`, to);
        placed.push([`${STAGE}/${p}`, to]);
      }
    } catch (e) {
      back(placed);
      for (const dir of emptied) mkdirSync(dir, { recursive: true });
      throw e;
    }
    return { ok: true, ms: Date.now() - t0, checkMs, size };
  } finally {
    rmSync(file, { force: true });
    discard(STAGE);
  }
}

if (import.meta.main) {
  const [cmd, ...rest] = process.argv.slice(2);
  mkdirSync(RUN, { recursive: true });
  try {
    if (cmd === "look") out(look(rest[0]));
    else if (cmd === "pack") out(await pack(rest));
    else if (cmd === "drop") out(drop(rest));
    else if (cmd === "restore") out(await restore(rest));
    else throw new Error(`unknown command: ${cmd}`);
  } catch (e) {
    process.stderr.write(`${e?.message ?? e}\n`);
    process.exit(1);
  }
}
