// No project の会話から始める repo の会話を、専用の台で動かす（#63、docs/08 の「台で始める」）。台帳と台を別々の Durable Object として動かす
import { beforeEach, expect, test } from "bun:test";
import { api, boxOf, clock, endTurn, github, idle, MIN, node, pass, phaseOf, post, reset, run, stored, until, type Thread } from "./cluster";
import { publicView, type StoredLink } from "../../lib/links";

const { containerOf } = await import("../../lib/container");
const { relay } = await import("../../lib/relay");

type View = {
  link: (Omit<StoredLink, "error"> & { error: { code: string; args?: Record<string, unknown> } | null; unit?: true }) | null; role: string | null; previous?: { role: string; text: string }[];
  after?: { turns: number; branch: string | null; pr: { number: number; url: string } | null; changes: boolean } | null;
};
type Ledger = {
  linkOf(thread: string): Promise<View>;
  revertLink(id: string): Promise<{ ok: boolean; path?: string }>;
  hiddenThreads(): Promise<string[]>;
};
const ledger = api as unknown as Ledger;
const SRC = "t-src";
const SCRATCH = "/home/node/.t3/scratch/2026-12-18-chat-0001";
const units = () => Object.keys(stored<Record<string, unknown>>("boxes") ?? {});
const linkOf = (thread = SRC) => stored<StoredLink>(`link:${(stored<string[]>(`linkBy:${thread}`) ?? [])[0]}`);

async function mainUp() {
  expect((await api.start()).ok).toBe(true);
  await until("main running", () => phaseOf("main") === "running");
}
/** main に No project の会話を置き、Claude が action-project start を流した形にする */
function ask(said: { user?: string; assistant?: string; thread?: string; repo?: string } = {}): Thread {
  const { user = "ShopApp の続きをやろう", assistant = "octo/app のことだと判断しました。", thread = SRC, repo = "octo/app" } = said;
  const t: Thread = {
    threadId: thread, title: "続き", branch: "", status: "completed", runCount: 1, reply: "", failure: "", sent: [], killed: 0, updatedAt: clock(), project: "scratch", worktree: `${SCRATCH}-${thread}`,
    messages: [{ type: "user_message", text: user, position: 0 }, { type: "assistant_message", text: assistant, position: 1 }],
  };
  boxOf("main").home.threads[thread] = t;
  boxOf("main").starts.push({ repo, reason: "題が一致した", thread });
  return t;
}
const ready = (thread = SRC) => until(`link of ${thread} ready`, () => linkOf(thread)?.state === "ready");
const SRC2 = "t-src2";
const listed = async () => (await api.history({})).sessions.map((s) => s.threadId).sort();
const stoppedUnit = (id: string) => until(`${id} stopped`, () => phaseOf(`container:${id}`) === "stopped" && !units().includes(id));

beforeEach(() => reset({ MAX_CONTAINERS: "2" }));

test("台数2では、頼みを拾った時点で台を起こし始め、台で clone して会話を起こす。道は台の environmentId になる", async () => {
  await mainUp();
  ask();
  await ledger.linkOf(SRC);
  const l = linkOf()!;
  expect(l.container).toMatch(/^chat-/);
  expect(units()).toEqual([l.container!]);
  await ready();
  const done = linkOf()!;
  const unit = boxOf(done.container!);
  expect(done.target!.path).toContain(unit.home.environment);
  expect(Object.keys(unit.home.threads)).toEqual([done.target!.threadId]);
  expect(unit.home.repos).toEqual(["octo/app"]);
  expect(boxOf("main").home.repos).toEqual([]);
  const first = unit.home.threads[done.target!.threadId].messages![0].text;
  expect(first).toContain("ShopApp の続きをやろう");
  expect(first).not.toContain("t3_thread_read");
  expect(first).not.toContain(SCRATCH);
  expect(publicView((await ledger.linkOf(SRC)) as unknown as Parameters<typeof publicView>[0], "en").link?.unit).toBe(true);
});

test("対象の画面の前のやり取りは、main が止まっていても、台の最初の文から出る", async () => {
  await mainUp();
  ask({ user: "<user>で囲んだ文 &lt;b&gt; と ShopApp", assistant: "octo/app です" });
  await ledger.linkOf(SRC);
  await ready();
  const target = linkOf()!.target!.threadId;
  expect((await api.stop()).ok).toBe(true);
  await until("all stopped", () => phaseOf("main") === "stopped" && !units().length);
  await mainUpUnit(linkOf()!.container!);
  const v = await ledger.linkOf(target);
  expect(v.role).toBe("target");
  expect(v.previous).toEqual([
    { role: "user", text: "<user>で囲んだ文 &lt;b&gt; と ShopApp" },
    { role: "assistant", text: "octo/app です" },
  ]);
  expect(v.after?.turns).toBe(1);
});
test("前のやり取りが t3 の1件の上限（2万字）より長くても、全部出す", async () => {
  await mainUp();
  const long = { user: `${"u".repeat(15_000)} ShopApp`, assistant: `${"a".repeat(15_000)} octo/app` };
  ask(long);
  await ledger.linkOf(SRC);
  await ready();
  const v = await ledger.linkOf(linkOf()!.target!.threadId);
  expect(v.previous).toEqual([{ role: "user", text: long.user }, { role: "assistant", text: long.assistant }]);
});
async function mainUpUnit(id: string) {
  const r = (await (node("main") as unknown as { startEnvironment(env: string): Promise<{ ok: boolean }> }).startEnvironment(boxOf(id).home.environment)) as { ok: boolean };
  expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
  await until(`${id} running`, () => phaseOf(`container:${id}`) === "running");
}

test("戻すと台を保存して止め、main が止まっていれば起こす。返す道は元の会話", async () => {
  await mainUp();
  ask();
  await ledger.linkOf(SRC);
  await ready();
  const l = linkOf()!;
  expect((await api.stop()).ok).toBe(true);
  await until("main stopped", () => phaseOf("main") === "stopped" && !units().length);
  await mainUpUnit(l.container!);
  const r = await ledger.revertLink(l.id);
  expect(r).toEqual({ ok: true, path: l.source.path });
  expect(linkOf()!.state).toBe("reverted");
  await until("unit stopped, main running", () => phaseOf(`container:${l.container}`) === "stopped" && phaseOf("main") === "running");
  expect(boxOf(l.container!).log).toContain("state.mjs save");
});

test("戻すときに枠が空いていなければ、止めた台が止まり終えてから main を起こす", async () => {
  await mainUp();
  ask();
  await ledger.linkOf(SRC);
  await ready();
  const l = linkOf()!;
  await api.stop();
  await until("all stopped", () => phaseOf("main") === "stopped" && !units().length);
  const r = await post();
  await until("run running", () => run(r.id).state === "running");
  github.pulls.push({ number: 1, branch: run(r.id).branch });
  endTurn(Object.values(boxOf(r.container!).home.threads)[0]);
  await until("run unit stopped", () => !["queued", "starting", "running"].includes(run(r.id).state) && !units().length);
  await mainUpUnit(r.container!);
  await mainUpUnit(l.container!);
  expect(units().sort()).toEqual([l.container!, r.container!].sort());
  expect(await ledger.revertLink(l.id)).toEqual({ ok: true, path: l.source.path });
  await until("main running after the unit stopped", () => phaseOf("main") === "running");
  expect(phaseOf(`container:${l.container}`)).toBe("stopped");
  expect(phaseOf(`container:${r.container}`)).toBe("running");
});

test("枠が空いていなければ main に回さずにやめ、上限と動いている台を理由に出す", async () => {
  const r = await post();
  await until("run unit running", () => run(r.id).state === "running");
  await mainUp();
  ask();
  await ledger.linkOf(SRC);
  const l = linkOf()!;
  expect(l.state).toBe("failed");
  expect(l.error).toMatchObject({ code: "link_container_limit", args: { max: 2, runs: 1, chats: 0 } });
  expect(boxOf("main").home.repos).toEqual([]);
});

// 元の会話のターンが動いている間は、alarm の中で実時間で待つので、この試験の時計では止めた後の形だけを見る
test("元の会話のターンを本人が止めていたら、つなぎをやめて起こした台も止める", async () => {
  await mainUp();
  ask().status = "interrupted";
  await ledger.linkOf(SRC);
  const id = linkOf()!.container!;
  expect(units()).toEqual([id]);
  await until("link failed", () => linkOf()!.state === "failed");
  expect(linkOf()!.error).toMatchObject({ code: "link_source_stopped" });
  await until("unit stopped", () => phaseOf(`container:${id}`) === "stopped" && !units().includes(id));
});

test("台の起動が失敗したら、つなぎを failed にする", async () => {
  await mainUp();
  ask();
  await ledger.linkOf(SRC);
  const unit = linkOf()!.container!;
  boxOf(unit).fail.add("start-t3");
  await until("link failed", () => linkOf()!.state === "failed", 30 * MIN);
  expect(linkOf()!.error).toMatchObject({ code: "link_stopped" });
});

test("台数を渡さない導入でも、1のままの導入でも、repo の会話は専用の台で始まり、main では clone しない（#96）", async () => {
  for (const vars of [{}, { MAX_CONTAINERS: "1" }] as Record<string, string>[]) {
    await reset(vars);
    await mainUp();
    ask();
    await ledger.linkOf(SRC);
    await ready();
    const l = linkOf()!;
    expect(l.container).toMatch(/^chat-/);
    expect(units()).toEqual([l.container!]);
    expect([boxOf("main").home.repos, Object.keys(boxOf("main").home.threads)]).toEqual([[], [SRC]]);
    expect(Object.keys(boxOf(l.container!).home.threads)).toEqual([l.target!.threadId]);
  }
});

test("台の No project の会話からの頼みは、つなぎを作らず、断ったことを台帳の記録に残す（#71）", async () => {
  await mainUp();
  ask();
  await ledger.linkOf(SRC);
  await ready();
  const unit = linkOf()!.container!;
  boxOf(unit).starts.push({ repo: "octo/other", reason: "名前が一致した", thread: "t-unit" });
  const refused = () => (stored<{ event: string; container?: string }[]>("log") ?? []).filter((e) => e.event === "link-refused" && e.container === unit);
  await until("refusal noted", () => refused().length > 0, 10 * MIN);
  expect(refused()).toMatchObject([{ error: "not the entrance", starts: [{ repo: "octo/other", thread: "t-unit" }] }]);
  expect(boxOf(unit).starts).toEqual([]);
  expect(stored("linkBy:t-unit")).toBeUndefined();
  expect(stored<string[]>("linkActive") ?? []).toEqual([]);
  expect(units()).toEqual([unit]);
});

test("台にある対象の元の会話は、左の一覧から隠さない", async () => {
  await mainUp();
  ask();
  await ledger.linkOf(SRC);
  await ready();
  await pass(2 * MIN);
  expect(await ledger.hiddenThreads()).toEqual([]);
});

test("main で有効にした Codex と Antigravity は、会話の台にだけ写す。run の台には写さない", async () => {
  reset({ MAX_CONTAINERS: "3" });
  await mainUp();
  boxOf("main").home.providers = { codex: true, antigravity: false };
  boxOf("main").home.claude = { "settings.json": "{}" };
  await api.stop();
  await until("main stopped", () => phaseOf("main") === "stopped");
  expect(stored("t3Providers")).toEqual({ codex: true, antigravity: false });
  await mainUp();
  ask();
  await ledger.linkOf(SRC);
  await ready();
  expect(boxOf(linkOf()!.container!).home.t3Defaults?.at(-1)).toBe(JSON.stringify({ codex: true, antigravity: false }));
  const r = await post();
  await until("run running", () => run(r.id).state === "running");
  expect(boxOf(r.container!).home.t3Defaults?.at(-1) ?? "").not.toContain("codex");
});

test("main のコンテナが止まっているとき、main の environmentId を名指しする画面には、待つ画面を出す", async () => {
  await mainUp();
  ask();
  await ledger.linkOf(SRC);
  await ready();
  const l = linkOf()!;
  await api.stop();
  await until("all stopped", () => phaseOf("main") === "stopped" && !units().length);
  const deps = { lang: "en", ledger: node("main"), unit: (id: string) => node(`container:${id}`), sandbox: (id: string) => containerOf(id).openSandbox(), assets: { fetch: async () => new Response(null, { status: 404 }) } } as unknown as Parameters<typeof relay>[1];
  const res = await relay(new Request(`https://action.example.com${l.source.path}`, { headers: { accept: "text/html", "sec-fetch-dest": "document" } }), deps);
  expect(res.status).toBe(503);
  expect(await res.text()).toContain(boxOf("main").home.environment);
  const plain = await relay(new Request("https://action.example.com/", { headers: { accept: "text/html", "sec-fetch-dest": "document" } }), deps);
  expect(plain.status).toBe(302);
});

// ---- #9 で確かめていなかった場面。対象の会話は必ず専用の台で起きる（#96）

test("台数3では、2つの No project の会話から、始める途中を重ねて別々の repo の会話を始められる", async () => {
  await reset({ MAX_CONTAINERS: "3" });
  await mainUp();
  ask();
  ask({ thread: SRC2, repo: "octo/other", user: "Other の README を読んで", assistant: "octo/other のことだと判断しました。" });
  await ledger.linkOf(SRC);
  const [a, b] = [linkOf()!, linkOf(SRC2)!];
  expect([a.state, b.state]).toEqual(["starting", "starting"]);
  expect(units().sort()).toEqual([a.container!, b.container!].sort());
  expect([stored(`unitRepo:${a.container}`), stored(`unitRepo:${b.container}`)]).toEqual([{ repo: "octo/app" }, { repo: "octo/other" }]);
  await ready();
  await ready(SRC2);
  const [x, y] = [linkOf()!, linkOf(SRC2)!];
  expect([boxOf(x.container!).home.repos, boxOf(y.container!).home.repos, boxOf("main").home.repos]).toEqual([["octo/app"], ["octo/other"], []]);
  expect(Object.keys(boxOf(x.container!).home.threads)).toEqual([x.target!.threadId]);
  expect(Object.keys(boxOf(y.container!).home.threads)).toEqual([y.target!.threadId]);
  expect(x.target!.path).toContain(boxOf(x.container!).home.environment);
  expect(y.target!.path).toContain(boxOf(y.container!).home.environment);
  expect(boxOf(y.container!).home.threads[y.target!.threadId].messages![0].text).toContain("Other の README を読んで");
  expect(boxOf(y.container!).home.threads[y.target!.threadId].messages![0].text).not.toContain("ShopApp");
  expect((await ledger.linkOf(SRC)).link?.target?.threadId).toBe(x.target!.threadId);
  expect((await ledger.linkOf(SRC2)).link?.target?.threadId).toBe(y.target!.threadId);
});

test("台数2では、2つ目の No project の会話は枠が無くて始まらず、1つ目を戻すと頼み直せる", async () => {
  await mainUp();
  ask();
  ask({ thread: SRC2, repo: "octo/other" });
  await ledger.linkOf(SRC);
  const first = linkOf()!;
  expect(linkOf(SRC2)).toMatchObject({ state: "failed", error: { code: "link_container_limit", args: { max: 2, main: 1, runs: 0, chats: 1 } } });
  expect(units()).toEqual([first.container!]);
  await ready();
  expect(await ledger.revertLink(first.id)).toEqual({ ok: true, path: first.source.path });
  await stoppedUnit(first.container!);
  await pass(MIN);
  ask({ thread: SRC2, repo: "octo/other" });
  await ledger.linkOf(SRC2);
  await ready(SRC2);
  expect(boxOf(linkOf(SRC2)!.container!).home.repos).toEqual(["octo/other"]);
});

test("対象の会話が PR を出すと、台の見回りの後、戻す確認に PR の番号とブランチが出る", async () => {
  await mainUp();
  ask();
  await ledger.linkOf(SRC);
  await ready();
  const l = linkOf()!;
  const target = boxOf(l.container!).home.threads[l.target!.threadId];
  expect((await ledger.linkOf(target.threadId)).after).toMatchObject({ pr: null });
  target.pulls = [{ repository: "octo/app", number: 31, url: "https://github.com/octo/app/pull/31", state: "open" }];
  target.updatedAt = clock();
  await pass(2 * MIN);
  expect((await ledger.linkOf(target.threadId)).after).toMatchObject({ branch: l.branch, pr: { number: 31, url: "https://github.com/octo/app/pull/31" } });
});

test("repo の環境変数は、チャットから始めた会話の台にも入り、後から保存した値も届く", async () => {
  expect(await api.setRepoEnv("octo/app", "API_KEY", "v1")).toMatchObject({ ok: true });
  await mainUp();
  ask();
  await ledger.linkOf(SRC);
  await ready();
  const unit = boxOf(linkOf()!.container!);
  const given = () => JSON.parse(unit.given.get("repo-env.mjs put")!.AGENT_CLOUD_REPO_ENV);
  expect(unit.log.filter((x) => x === "repo-env.mjs put").length).toBe(1);
  expect(given()).toEqual({ API_KEY: "v1" });
  expect(await api.setRepoEnv("octo/app", "REGION", "v2")).toMatchObject({ ok: true });
  await idle();
  expect(given()).toEqual({ API_KEY: "v1", REGION: "v2" });
});

test("台を起こしている途中で戻すと、対象の会話を作らずに台を止め、元の会話だけが残る", async () => {
  await mainUp();
  ask();
  await ledger.linkOf(SRC);
  const l = linkOf()!;
  expect(phaseOf(`container:${l.container}`)).toBe("starting");
  expect(await ledger.revertLink(l.id)).toEqual({ ok: true, path: l.source.path });
  await stoppedUnit(l.container!);
  await pass(2 * MIN);
  expect(linkOf()).toMatchObject({ state: "reverted", target: null });
  expect(boxOf(l.container!).log).not.toContain("t3 thread start");
  expect(phaseOf("main")).toBe("running");
  expect(await listed()).toEqual([SRC]);
  expect(await ledger.hiddenThreads()).toEqual([]);
});

test("台が会話を起こしている最中に戻すと、起きた対象の会話を履歴に出さない", async () => {
  await mainUp();
  ask();
  await ledger.linkOf(SRC);
  const l = linkOf()!;
  const unit = boxOf(l.container!);
  unit.during.set("t3 thread start", async () => {
    unit.during.delete("t3 thread start");
    expect(await ledger.revertLink(l.id)).toEqual({ ok: true, path: l.source.path });
  });
  await stoppedUnit(l.container!);
  await pass(2 * MIN);
  expect(unit.log).toContain("t3 thread start");
  expect(linkOf()).toMatchObject({ state: "reverted", target: { threadId: Object.keys(unit.home.threads)[0] } });
  expect(await listed()).toEqual([SRC]);
  expect((await ledger.linkOf(SRC)).link).toMatchObject({ state: "reverted" });
});

test("対象のターンの途中で戻すと、台を保存して止め、履歴には元の会話だけを出す", async () => {
  await mainUp();
  ask();
  await ledger.linkOf(SRC);
  await ready();
  const l = linkOf()!;
  const unit = boxOf(l.container!);
  expect(unit.home.threads[l.target!.threadId].status).toBe("running");
  await pass(2 * MIN);
  expect(await listed()).toEqual([l.target!.threadId]);
  expect(await ledger.revertLink(l.id)).toEqual({ ok: true, path: l.source.path });
  expect(await ledger.revertLink(l.id)).toEqual({ ok: true, path: l.source.path });
  await stoppedUnit(l.container!);
  expect(unit.log.filter((x) => x === "state.mjs save").length).toBeGreaterThan(0);
  expect(phaseOf("main")).toBe("running");
  expect(await listed()).toEqual([SRC]);
});

test("戻すと、戻した repo を、入口の候補の道具が読むファイルにすぐ書く", async () => {
  const back = () => JSON.parse(boxOf("main").tmp.get("/tmp/agent-cloud/project-links.json.tmp") ?? "{}").back;
  await mainUp();
  ask();
  await ledger.linkOf(SRC);
  await ready();
  await idle();
  expect(back()).toEqual({});
  const l = linkOf()!;
  expect(await ledger.revertLink(l.id)).toEqual({ ok: true, path: l.source.path });
  expect(back()).toEqual({ [SRC]: ["octo/app"] });
  await stoppedUnit(l.container!);
  await pass(MIN);
  ask();
  await ledger.linkOf(SRC);
  const again = linkOf()!;
  expect(again.id).not.toBe(l.id);
  expect(await ledger.revertLink(again.id)).toEqual({ ok: true, path: l.source.path });
  expect(back()).toEqual({ [SRC]: ["octo/app"] });
});

// 元の会話のターンが動いている間、main の alarm は実時間で待つ。この試験の時計は進まないので、待つ段に戻った所でターンを終える
test("起こしている途中に元の会話へ続きを送ると、続きのターンの終わりを待ってから起こし、続きも引き継ぐ", async () => {
  await mainUp();
  const t = ask();
  await ledger.linkOf(SRC);
  await until("the unit is told", () => linkOf()!.step === "launch");
  const unit = linkOf()!.container!;
  expect(linkOf()!.launches).toBe(0);
  Object.assign(t, { status: "running", runCount: 2 });
  t.messages!.push({ type: "user_message", text: "あと、好きな色は青だと覚えておいて", position: 2 });
  await until("back to waiting", () => linkOf()!.step === "wait");
  expect(linkOf()).toMatchObject({ state: "starting", launches: 0, target: null });
  expect(boxOf(unit).log).not.toContain("t3 thread start");
  t.messages!.push({ type: "assistant_message", text: "覚えました。", position: 3 });
  endTurn(t);
  await ready();
  const done = linkOf()!;
  expect([done.container, done.upTo, done.launches]).toEqual([unit, 3, 1]);
  expect(Object.keys(boxOf(unit).home.threads)).toEqual([done.target!.threadId]);
  expect((await ledger.linkOf(done.target!.threadId)).previous).toEqual([
    { role: "user", text: "ShopApp の続きをやろう" },
    { role: "assistant", text: "octo/app のことだと判断しました。" },
    { role: "user", text: "あと、好きな色は青だと覚えておいて" },
    { role: "assistant", text: "覚えました。" },
  ]);
});
