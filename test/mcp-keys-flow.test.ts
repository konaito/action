import { expect, test } from "bun:test";
import { page } from "../lib/page";
import { root } from "./files";

test("GitHub と Claude の鍵の道具は値を受けず返さず、変えた回だけを記録する（test/isolated/mcp-keys-flow.ts）", async () => {
  const p = Bun.spawn([process.execPath, "test", "./test/isolated/mcp-keys-flow.ts"], { cwd: root, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  expect(code, `${out}\n${err}`).toBe(0);
}, 60_000);

class El {
  [key: string]: any;
  dataset: Record<string, string> = {};
  value = "";
  constructor(public hidden = false) {}
  addEventListener() {}
  append() {}
  replaceChildren() {}
  setAttribute() {}
}

function openPage(search: string) {
  const markup = page("en");
  const els = new Map([...markup.matchAll(/<[a-z]+[^>]* id="([^"]+)"[^>]*>/g)].map((m) => [m[1], new El(/ hidden>/.test(m[0]))]));
  const seen: string[] = [];
  const replaced: string[] = [];
  const requests: string[] = [];
  for (const [id, el] of els) {
    el.focus = () => void seen.push(`focus ${id}`);
    el.closest = () => ({ scrollIntoView: () => void seen.push(`scroll ${id}`) });
  }
  const env = {
    document: { documentElement: { lang: "en" }, hidden: false, getElementById: (id: string) => els.get(id) ?? null, querySelector: () => new El(), createElement: () => new El(), addEventListener() {} },
    window: { addEventListener() {} },
    location: { origin: "https://action.example.com", protocol: "https:", pathname: "/action", search, hash: "", href: `https://action.example.com/action${search}` },
    history: { replaceState: (_s: unknown, _t: string, url: string) => void replaced.push(url) },
    navigator: { language: "en-US" },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    fetch: async (url: string, init?: RequestInit) => {
      requests.push(`${init?.method ?? "GET"} ${url}`);
      return { ok: false, status: 503, json: async () => ({}) };
    },
    setTimeout: () => 0,
    clearTimeout() {},
    Option: El,
  };
  new Function(...Object.keys(env), markup.split("<script>\n")[1].split("</script>")[0])(...Object.values(env));
  return { els, seen, replaced, writes: requests.filter((r) => !r.startsWith("GET ")) };
}

test("上限の URL は設定の欄を開くだけで、値を URL から読まず、何も送らない", () => {
  const p = openPage("?enter=limits&lim-monthlyHours=744&monthlyHours=744");
  expect(p.seen).toEqual(["scroll lim-monthlyHours", "focus lim-monthlyHours"]);
  expect([p.els.get("settings")!.open, p.els.get("lim-monthlyHours")?.value ?? ""]).toEqual([true, ""]);
  expect(p.replaced).toEqual(["/action"]);
  expect(p.writes).toEqual([]);
});

test("道具が返す URL は秘密の欄を開くだけで、値は URL から読まず、何も送らない", () => {
  const value = "ghp_" + "a".repeat(36);
  const gh = openPage(`?enter=github-token&gh-owner=acme&gh-token=${value}&value=${value}`);
  expect(gh.seen).toEqual(["scroll gh-token", "focus gh-token"]);
  expect([gh.els.get("gh-owner")!.value, gh.els.get("gh-token")!.value]).toEqual(["acme", ""]);
  expect(gh.els.get("gh-fine")!.href).toContain("target_name=acme");
  expect(gh.replaced).toEqual(["/action"]);
  expect(gh.writes).toEqual([]);

  const claude = openPage("?enter=claude-key&key=sk-ant-x");
  expect(claude.seen).toEqual(["scroll key", "focus key"]);
  expect(claude.els.get("key")!.value).toBe("");
  expect(claude.writes).toEqual([]);

  expect(openPage(`?enter=github-token&gh-owner=${value}`).els.get("gh-owner")!.value).toBe("");
  for (const search of ["", "?enter=constructor", "?enter=nope"]) {
    const p = openPage(search);
    expect([p.seen, p.replaced]).toEqual([[], []]);
  }
});
