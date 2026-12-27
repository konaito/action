// 製品の名前が Yonabe だったときの名前のうち、まだ受けるものと、外したもの（#113）。古い名前を照らす試験は、このファイルと test/isolated/legacy-names-flow.ts にだけ置く
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { markerIn } from "../client/chat.js";
import { movedLink, sandboxClassToKeep } from "../lib/legacy-names";
import { render } from "../lib/messages";
import { relay, type RelayDeps } from "../lib/relay";
import { checkName } from "../lib/repo-env";
import { parseRunRequest } from "../lib/runs";
import legacyGate from "../middleware/03.legacy-names";
import { configCopy, stateDir, Store } from "../scripts/install-lib";
import { scan } from "../scripts/private-values";
import { gitFiles, root } from "./files";

const ORIGIN = "https://app.example.com";
const read = (p: string) => readFileSync(join(root, p), "utf8");
const req = (path: string, method = "GET") => new Request(`${ORIGIN}${path}`, { method });

test("前の会話に残る、画面と戻す画面へのリンクだけを新しい道へ移す。ほかの古い道は受けない", () => {
  expect(movedLink(req("/yonabe/links/l_abc"))).toBe("/action/links/l_abc");
  expect(movedLink(req("/yonabe/links/l_abc?lang=ja"))).toBe("/action/links/l_abc?lang=ja");
  expect(movedLink(req("/yonabe"))).toBe("/action");
  expect(movedLink(req("/yonabe?lang=ja"))).toBe("/action?lang=ja");
  for (const p of ["/yonabe", "/yonabe/links/l_abc"]) expect([p, movedLink(req(p, "POST"))]).toEqual([p, null]);
  for (const p of ["/yonabex", "/yonabe/", "/yonabe/api/status", "/yonabe/api/links", "/yonabe/chat.js", "/yonabe/oauth/callback?state=s&code=c", "/yonabe/links/", "/yonabe/links/l_a/b", "/x/yonabe/links/l_a", "/action/links/l_abc", "/"])
    expect([p, movedLink(req(p))]).toEqual([p, null]);
});

test("middleware は、前の会話のリンクを302で移し、外した古い道は中継に渡す", async () => {
  const seen: string[] = [];
  const through = async (r: Request) => {
    const c = { req: { raw: r }, redirect: (to: string, status: number) => void seen.push(`redirect ${status} ${to}`) };
    await (legacyGate as unknown as (c: unknown, next: () => Promise<void>) => Promise<unknown>)(c, async () => void seen.push(`next ${r.method} ${new URL(r.url).pathname}`));
  };
  await through(req("/yonabe/links/l_abc"));
  await through(req("/yonabe"));
  await through(req("/yonabe/api/stop", "POST"));
  await through(req("/yonabe/oauth/callback?state=s&code=c"));
  expect(seen).toEqual(["redirect 302 /action/links/l_abc", "redirect 302 /action", "next POST /yonabe/api/stop", "next GET /yonabe/oauth/callback"]);
});

test("外した古い道は、API と POST なら no_route の404になる。画面を開くと、main が止まっていれば /action へ移り、動いていれば t3 の画面になる", async () => {
  const deps = (up: boolean): RelayDeps => ({
    lang: "en",
    ledger: { relayInfo: async () => ({ main: up ? { bearer: "b" } : null, environments: {}, up: [] }), environmentView: async () => null, suspect: async () => {} },
    unit: () => ({ unitAccess: async () => null, unitSuspect: async () => {} }),
    sandbox: async () => ({ running: async () => true, fetch: () => Promise.reject(new Error("the container must not be asked")) }),
    assets: { fetch: async (path) => new Response(`asset ${path}`, { headers: { "content-type": "text/html" } }) },
    transcript: async () => null,
  });
  const page = (path: string) => new Request(`${ORIGIN}${path}`, { headers: { accept: "text/html", "sec-fetch-dest": "document" } });
  for (const r of [req("/yonabe/api/status"), req("/yonabe/api/stop", "POST"), req("/yonabe/chat.js")]) {
    const res = await relay(r, deps(true));
    expect([r.url, res.status, ((await res.json()) as { code: string }).code]).toEqual([r.url, 404, "no_route"]);
  }
  for (const path of ["/yonabe/oauth/callback?state=s&code=c"]) {
    const down = await relay(page(path), deps(false));
    expect([path, down.status, down.headers.get("location")]).toEqual([path, 302, "/action"]);
    const up = await relay(page(path), deps(true));
    expect([path, up.status, await up.text()]).toEqual([path, 200, expect.stringContaining("asset /index.html")]);
  }
});

test("Access の検査と別のサイトからの要求の検査の後ろで、前の会話のリンクを受ける", () => {
  const order = ["00.egress.ts", "01.access.ts", "02.service-worker.ts", "03.legacy-names.ts"];
  const files = Bun.spawnSync(["ls", join(root, "middleware")]).stdout.toString().trim().split("\n");
  expect(files).toEqual(order);
});

test("OAuth の戻り先は、新しい道だけを使う", () => {
  expect(read("routes/action/oauth/callback.ts")).toContain("redirectUri: callbackUrl(c.req.url)");
});

test("名前の形が違う task の断りには、新しい道を書く", () => {
  const r = parseRunRequest({ repo: "octo/app", task: "Bad Name" }, null);
  expect("error" in r && render(r.error, "en")).toBe("octo/app: .action/tasks.json has no task named Bad Name");
});

test("決まった命令の run は、古い道にだけファイルがある repo では断る（test/isolated/legacy-names-flow.ts）", async () => {
  const p = Bun.spawn([process.execPath, "test", "./test/isolated/legacy-names-flow.ts"], { cwd: root, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  expect(code, `${out}\n${err}`).toBe(0);
}, 60_000);

test("環境変数の名前は、新しい接頭辞だけを予約する", () => {
  for (const name of ["ACTION_TASK", "action_x"]) expect([name, checkName(name)?.code]).toEqual([name, "env_name_reserved"]);
  for (const name of ["ACTIONS_TOKEN", "YONABE_TASK"]) expect([name, checkName(name)]).toEqual([name, null]);
});

test("会話の目印は、新しい道の形も、移す前の道の形も読む", () => {
  expect(markerIn("[Project changed to octo/app](/action/links/l_new1)")).toEqual({ repo: "octo/app", id: "l_new1" });
  expect(markerIn("[Project changed to octo/app](/yonabe/links/l_old1)")).toEqual({ repo: "octo/app", id: "l_old1" });
  expect(markerIn("[Project changed to octo/app](/other/links/l_x)")).toBeNull();
  expect(read("client/chat.js")).toContain(`bubble?.querySelector(MARKER_LINK)`);
});

test("setup の控えは、新しい置き場と新しい名前だけを使う。古い置き場には触らない", () => {
  const home = mkdtempSync(join(tmpdir(), "names-home-"));
  const before = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = home;
  try {
    mkdirSync(join(home, "yonabe", "old"), { recursive: true });
    writeFileSync(join(home, "yonabe", "old", "yonabe.config.json"), "{}");
    expect(stateDir("old")).toBe(join(home, "action", "old"));
    expect(configCopy(join(home, "yonabe", "old"))).toBe(join(home, "yonabe", "old", "action.config.json"));
    expect(new Store("old", "a").state).toEqual({ version: 1, name: "old", accountId: "a" });
  } finally {
    if (before === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = before;
  }
});

test("控えの無い導入で setup を流すと、Worker が既にあるので、何も作らずに止まる", () => {
  const setup = read("scripts/setup.ts");
  const stop = setup.indexOf("if (worker && worker.id !== st().workerId) throw new Stop(");
  expect(stop).toBeGreaterThan(0);
  for (const write of ["remember();", 'store.write("master-key"']) expect([write, setup.indexOf(write) > stop]).toEqual([write, true]);
});

test("台本は、古い名前の設定ファイルしか無ければ、設定が無いと言って止まる", () => {
  const dir = mkdtempSync(join(tmpdir(), "names-config-"));
  mkdirSync(join(dir, "scripts"));
  writeFileSync(join(dir, "scripts", "config.sh"), read("scripts/config.sh"));
  const picked = () => {
    const p = Bun.spawnSync(["bash", "-c", '. scripts/config.sh; printf %s "$ACTION_NAME"'], { cwd: dir, env: { PATH: process.env.PATH ?? "" } });
    return [p.exitCode, p.stdout.toString(), p.stderr.toString().trim()];
  };
  writeFileSync(join(dir, "yonabe.config.json"), JSON.stringify({ name: "old" }));
  expect(picked()).toEqual([1, "", "action.config.json が無い。先に bun run setup を流す"]);
  writeFileSync(join(dir, "action.config.json"), JSON.stringify({ name: "new" }));
  expect(picked()).toEqual([0, "new", ""]);
});

test("setup は Durable Object のクラス名を設定に書く。Worker がもうあって名前の無い導入には、前の既定を書く", () => {
  expect(sandboxClassToKeep("Mine", true, "Fresh")).toBe("Mine");
  expect(sandboxClassToKeep("Mine", false, "Fresh")).toBe("Mine");
  expect(sandboxClassToKeep(undefined, true, "Fresh")).toBe("YonabeSandbox");
  expect(sandboxClassToKeep(undefined, false, "Fresh")).toBe("Fresh");
  expect(read("scripts/setup.ts")).toContain("sandboxClass: sandboxClassToKeep(given.names?.sandboxClass, Boolean(worker), namesOf(given).sandboxClass)");
});

test("名前を変え忘れた設定ファイルも、gitignore が無視する。見本は無視しない", () => {
  if (!gitFiles()) return;
  const ignored = (f: string) => Bun.spawnSync(["git", "check-ignore", "-q", "--no-index", f], { cwd: root }).exitCode;
  expect(["action.config.json", "yonabe.config.json", "action.config.example.json"].map(ignored)).toEqual([0, 0, 1]);
});

test("個人の値の検査は、clone の URL の repo の名前を、改名の前の形でも後の形でも通す", () => {
  const dir = mkdtempSync(join(tmpdir(), "names-kept-"));
  const kept: [string, string][] = [["README.md", "git clone https://github.com/{name}/{repo}.git"]];
  const found = (line: string) => (writeFileSync(join(dir, "README.md"), `${line}\n`), scan(dir, ["README.md"], ["someone"], kept));
  expect(found("git clone https://github.com/someone/yonabe.git")).toEqual([]);
  expect(found("git clone https://github.com/someone/action.git")).toEqual([]);
  expect(found("git clone https://github.com/someone/other.git")).toEqual(["README.md:1 .private-values の 1 番目", "README.md 名前を残すと決めた行が無い: git clone https://github.com/{name}/{repo}.git"]);
});

// ---- 古い名前を置いてよい場所の一覧。ここに無い場所に古い名前が残っていれば、下の試験が落ちる。受ける口を外したら、その行も消す
const WHOLE_FILES = ["lib/legacy-names.ts", "test/legacy-names.test.ts", "test/isolated/legacy-names-flow.ts", "test/fixtures/one-container.json"];
const CLONE = [/^git clone https:\/\/github\.com\/[\w-]+\/yonabe\.git$/, /^cd yonabe$/];
const KEPT_LINES: Record<string, RegExp[]> = {
  "CLAUDE.md": [/^- `lib\/legacy-names\.ts`は、/],
  "README.md": CLONE,
  "README.ja.md": CLONE,
  "client/chat.js": [/^\/\/ 製品の名前が Yonabe だったときに始めた会話/, /^const MARKER = /, /^const MARKER_LINK = /],
  "docs/07-mcp-gateway.md": [/持ち主の環境で確かめた（2026-12-17）/],
  "scripts/private-values.ts": [/^const REPO = /],
  "scripts/startup-stages.sh": [/\/tmp\/yonabe-docker\.lock/],
};
const KEPT_SECTIONS: Record<string, string> = { "README.md": "### Updating from Yonabe", "README.ja.md": "### Yonabeからの更新" };
const OLD_NAME = /yonabe/i;

/** 見出しから次の見出しの手前までの行の番号 */
function sectionLines(lines: string[], heading: string | undefined): Set<number> {
  const from = heading === undefined ? -1 : lines.indexOf(heading);
  if (from < 0) return new Set();
  const next = lines.findIndex((l, i) => i > from && l.startsWith("#"));
  return new Set(lines.map((_, i) => i).slice(from, next < 0 ? lines.length : next));
}

function strayOldNames(dir: string, files: string[]): string[] {
  const stray: string[] = [];
  for (const f of files) {
    if (OLD_NAME.test(f)) stray.push(`${f} (the path)`);
    if (WHOLE_FILES.includes(f)) continue;
    const lines = readFileSync(join(dir, f), "utf8").split("\n");
    const section = sectionLines(lines, KEPT_SECTIONS[f]);
    const kept = KEPT_LINES[f] ?? [];
    const used = new Set<RegExp>();
    lines.forEach((line, i) => {
      if (!OLD_NAME.test(line) || section.has(i)) return;
      const by = kept.find((k) => k.test(line));
      if (by) used.add(by);
      else stray.push(`${f}:${i + 1}`);
    });
    for (const k of kept) if (!used.has(k)) stray.push(`${f} no line for ${k}`);
    if (KEPT_SECTIONS[f] !== undefined && !section.size) stray.push(`${f} no section ${KEPT_SECTIONS[f]}`);
  }
  return stray;
}

test("古い名前は、一覧にある場所にだけ残っている", () => {
  const all = gitFiles();
  if (!all) return;
  expect(all.length).toBeGreaterThan(200);
  expect(strayOldNames(root, all)).toEqual([]);
  for (const f of [...WHOLE_FILES, ...Object.keys(KEPT_LINES)]) expect(all).toContain(f);
});

test("古い名前の検査は、一覧に無い場所の名前と、一覧にあるのに無くなった行を知らせる", () => {
  const dir = mkdtempSync(join(tmpdir(), "names-stray-"));
  const put = (files: Record<string, string>) => {
    for (const [f, body] of Object.entries(files)) writeFileSync(join(dir, f), body);
    return strayOldNames(dir, Object.keys(files));
  };
  const lock = "lockf -k /tmp/yonabe-docker.lock true\n";
  mkdirSync(join(dir, "scripts"));
  expect(put({ "scripts/startup-stages.sh": `set -e\n${lock}` })).toEqual([]);
  expect(put({ "scripts/startup-stages.sh": `${lock}Yonabe\n` })).toEqual(["scripts/startup-stages.sh:2"]);
  expect(put({ "scripts/startup-stages.sh": "set -e\n" })).toEqual(["scripts/startup-stages.sh no line for /\\/tmp\\/yonabe-docker\\.lock/"]);
  expect(put({ "notes.md": "ok\nthe YONABE_TASK variable\n" })).toEqual(["notes.md:2"]);
  expect(put({ "yonabe.md": "ok\n" })).toEqual(["yonabe.md (the path)"]);
  const readme = "# x\ngit clone https://github.com/someone/yonabe.git\ncd yonabe\n### Updating from Yonabe\nold `/yonabe`\n## Remove\n";
  expect(put({ "README.md": readme })).toEqual([]);
  expect(put({ "README.md": `${readme}Yonabe\n` })).toEqual(["README.md:7"]);
  expect(put({ "README.md": readme.replace("### Updating from Yonabe\nold `/yonabe`\n", "") })).toEqual(["README.md no section ### Updating from Yonabe"]);
});
