// コンテナの agy の台本（action-agy.mjs、task.mjs の agy、state.mjs save --agy-login）を、偽の agy で流す（docs/09）
import { afterAll, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const container = join(import.meta.dir, "..", "container");
const dir = realpathSync(mkdtempSync(join(tmpdir(), "action-agy-")));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let seq = 0;

const TOKEN = ".t3/userdata/providers/antigravity/antigravity/antigravity-acp/antigravity-oauth-token";
function place(signedIn: boolean) {
  const home = join(dir, `home${++seq}`);
  const bin = join(home, "bin");
  mkdirSync(bin, { recursive: true });
  if (signedIn) {
    mkdirSync(join(home, TOKEN, ".."), { recursive: true });
    writeFileSync(join(home, TOKEN), "fake-token");
  }
  return { home, bin, run: join(dir, `run${seq}`), mark: join(dir, `mark${seq}`) };
}
function agy(at: ReturnType<typeof place>, script: string, args = ["-p", "hi"], env: Record<string, string> = {}) {
  writeFileSync(join(at.bin, "agy"), `#!/bin/sh\necho "$@" >> "${at.home}/argv"\n${script}\n`);
  chmodSync(join(at.bin, "agy"), 0o755);
  const t0 = Date.now();
  const r = spawnSync("node", [join(container, "action-agy.mjs"), ...args], { env: { PATH: `${at.bin}:${process.env.PATH}`, AGENT_CLOUD_HOME: at.home, ACTION_AGY_MARK: at.mark, ...env }, encoding: "utf8", timeout: 30_000 });
  return { code: r.status, out: r.stdout, err: r.stderr, ms: Date.now() - t0, argv: () => readFileSync(join(at.home, "argv"), "utf8") };
}

test("ログインの置き場を指して agy を呼び、返事と終了コードを返す", () => {
  const at = place(true);
  const r = agy(at, "echo OK");
  expect([r.code, r.out, existsSync(at.mark)]).toEqual([0, "OK\n", false]);
  expect(r.argv()).toBe(`--gemini_dir=${at.home}/.t3/userdata/providers/antigravity/antigravity --app_data_dir=antigravity-acp --print-timeout=600s -p hi\n`);
});

test("ログインが無ければ agy を呼ばずに 77 で終わり、失効の印を置く", () => {
  const at = place(false);
  const r = agy(at, "echo OK");
  expect([r.code, existsSync(at.mark), existsSync(join(at.home, "argv"))]).toEqual([77, true, false]);
  expect(r.err).toContain("not signed in");
});

test("agy がログインを求めたら、待たずに 77 で終わり、ログインの URL を出さない", () => {
  const at = place(true);
  const r = agy(at, 'echo "Authentication required. Please visit https://accounts.example.com/auth?state=s" >&2; exec sleep 60');
  expect([r.code, existsSync(at.mark)]).toEqual([77, true]);
  expect(r.err).not.toContain("accounts.example.com");
  expect(r.ms).toBeLessThan(20_000);
});

test("返事が空の終了コード0は失敗にする。時間の上限を過ぎたら止める", () => {
  expect(agy(place(true), "exit 0")).toMatchObject({ code: 1, err: expect.stringContaining("without a response") });
  const r = agy(place(true), "exec sleep 60", ["-p", "hi"], { ACTION_AGY_TIMEOUT: "1" });
  expect(r.code).toBe(124);
  expect(agy(place(true), "echo partial; exit 3")).toMatchObject({ code: 3, out: "partial\n" });
});

test("agy が残した子が出力をつかんでいても、時間の上限で終わる", () => {
  const r = agy(place(true), "sleep 40", ["-p", "hi"], { ACTION_AGY_TIMEOUT: "1" });
  expect(r.code).toBe(124);
  expect(r.ms).toBeLessThan(20_000);
}, 60_000);

test("ログインの置き場が2つあれば、新しく書かれた方を使う", () => {
  const at = place(true);
  const other = join(at.home, TOKEN.replace("antigravity/antigravity/", "antigravity/antigravity_2/"));
  mkdirSync(join(other, ".."), { recursive: true });
  writeFileSync(other, "fake-token");
  utimesSync(join(at.home, TOKEN), new Date("2020-01-01"), new Date("2020-01-01"));
  expect(agy(at, "echo OK").argv()).toContain("providers/antigravity/antigravity_2 ");
});

test("ログインや置き場を変えうる命令と指定は受けない", () => {
  for (const args of [["login"], ["logout"], ["-p", "hi", "--gemini_dir=/tmp/x"], ["--app-data-dir", "x", "-p", "hi"], ["--model", "x"]]) {
    const at = place(true);
    const r = agy(at, "echo OK", args);
    expect([args, r.code, existsSync(join(at.home, "argv"))]).toEqual([args, 2, false]);
  }
});

const repo = (home: string) => {
  const at = join(home, "work/acme/app");
  mkdirSync(at, { recursive: true });
  const git = (...a: string[]) => execFileSync("git", ["-C", at, ...a], { encoding: "utf8" }).trim();
  git("init", "-q");
  writeFileSync(join(at, "keep"), "x\n");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
  return { path: at, commit: git("rev-parse", "HEAD") };
};
async function task(signedIn: boolean, argv: string[]) {
  const at = place(signedIn);
  const r = repo(at.home);
  const env = { PATH: process.env.PATH ?? "", AGENT_CLOUD_HOME: at.home, AGENT_CLOUD_RUN: at.run };
  const call = (cmd: string) => {
    const p = spawnSync("node", [join(container, "task.mjs"), cmd, "r_agy000001"], { env: { ...env, ACTION_TASK: JSON.stringify({ repo: r.path, commit: r.commit, argv, timeoutSec: 30, env: {}, agy: true }) }, encoding: "utf8" });
    return JSON.parse(p.stdout);
  };
  expect(call("start")).toEqual({ started: true });
  let seen = call("read");
  for (let i = 0; seen.state !== "done" && i < 100; i++) {
    await Bun.sleep(100);
    seen = call("read");
  }
  call("clean");
  return { seen, at };
}

test("agy の task は、ログインが無ければ命令を起こさずに signedOut で終える", async () => {
  const { seen, at } = await task(false, ["sh", "-c", 'touch "$HOME/ran"']);
  expect(seen).toMatchObject({ state: "done", signedOut: true, exitCode: null });
  expect(existsSync(join(at.home, "ran"))).toBe(false);
}, 30_000);

test("命令の中で失効の印が置かれたら、命令が0で終わっても signedOut にする", async () => {
  expect((await task(true, ["sh", "-c", 'touch "$ACTION_AGY_MARK"; exit 0'])).seen).toMatchObject({ state: "done", signedOut: true, exitCode: 0 });
  expect((await task(true, ["true"])).seen).toMatchObject({ signedOut: false, exitCode: 0 });
}, 30_000);

function save(home: string) {
  const run = join(dir, `save${++seq}`);
  const p = spawnSync(process.execPath, [join(container, "state.mjs"), "save", "--agy-login"], { env: { ...process.env, AGENT_CLOUD_HOME: home, AGENT_CLOUD_RUN: run, AGENT_CLOUD_BACKUP_KEY: Buffer.alloc(32, 7).toString("base64") }, encoding: "utf8" });
  return { run, result: JSON.parse(p.stdout) };
}
function restore(run: string, home: string) {
  mkdirSync(home, { recursive: true });
  execFileSync("cp", [join(run, "save.bin"), join(run, "restore.bin")]);
  execFileSync(process.execPath, [join(container, "state.mjs"), "restore"], { env: { ...process.env, AGENT_CLOUD_HOME: home, AGENT_CLOUD_RUN: run, AGENT_CLOUD_BACKUP_KEY: Buffer.alloc(32, 7).toString("base64") } });
}

test("agy の台の退避はログインのファイルだけで、HOME のほかの物は戻らない", () => {
  const at = place(true);
  for (const f of [".bashrc", ".gitconfig", "work/x", ".t3/userdata/settings.json", `${TOKEN}/../../config/mcp_config.json`]) {
    mkdirSync(join(at.home, f, ".."), { recursive: true });
    writeFileSync(join(at.home, f), "planted");
  }
  const saved = save(at.home);
  expect(saved.result).toMatchObject({ login: true });
  const back = join(dir, "back");
  restore(saved.run, back);
  expect(execFileSync("find", [back, "-type", "f"], { encoding: "utf8" }).trim()).toBe(join(back, TOKEN));
});

test("ログインが無いか、symlink に置き換わっていたら、何も保存しない", () => {
  expect(save(place(false).home).result).toMatchObject({ login: false, size: 0 });
  const at = place(true);
  writeFileSync(join(at.home, "secret"), "x");
  rmSync(join(at.home, TOKEN));
  symlinkSync(join(at.home, "secret"), join(at.home, TOKEN));
  expect(save(at.home).result).toMatchObject({ login: false });
});
