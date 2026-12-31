import { expect, test } from "bun:test";
import { page } from "../lib/page";
import { root } from "./files";

test("外部の MCP と API トークンの道具は値を受けず返さず、変えた回だけを記録する（test/isolated/mcp-connections-flow.ts）", async () => {
  const p = Bun.spawn([process.execPath, "test", "./test/isolated/mcp-connections-flow.ts"], { cwd: root, stdout: "pipe", stderr: "pipe" });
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
  const writes = () => requests.filter((r) => !r.startsWith("GET "));
  const submit = async () => {
    await els.get("mcp-form")!.onsubmit({ preventDefault() {} });
    await Bun.sleep(0);
  };
  return { els, seen, replaced, writes, submit };
}

test("外部の MCP の欄を開く URL は、名前と URL だけを入れる。トークンは URL から読まず、何も送らない", () => {
  const open = (fields: Record<string, string>) => openPage(`?${new URLSearchParams({ enter: "mcp-token", ...fields })}`);
  const p = open({ "mcp-name": "linear", "mcp-url": "https://mcp.example.com/sse", "mcp-token": "MARK-token" });
  expect(p.seen).toEqual(["scroll mcp-token", "focus mcp-token"]);
  expect(["mcp-name", "mcp-url", "mcp-token"].map((id) => p.els.get(id)!.value)).toEqual(["linear", "https://mcp.example.com/sse", ""]);
  expect(p.replaced).toEqual(["/action"]);
  expect(p.writes()).toEqual([]);

  for (const url of ["http://mcp.example.com/sse", "https://mcp.example.com/sse?key=MARK", "https://me:MARK@example.com/sse", "javascript:alert(1)"])
    expect(open({ "mcp-url": url }).els.get("mcp-url")!.value).toBe("");
  expect(open({ "mcp-name": "Bad Name" }).els.get("mcp-name")!.value).toBe("");
});

test("URL で欄を埋めたときは、トークンが空のまま押しても OAuth の接続を始めない", async () => {
  const p = openPage(`?${new URLSearchParams({ enter: "mcp-token", "mcp-name": "linear", "mcp-url": "https://mcp.example.com/sse" })}`);
  const token = p.els.get("mcp-token")!;
  const button = p.els.get("mcp-add")!;
  await p.submit();
  expect(p.writes()).toEqual([]);
  expect([token.required, button.textContent]).toEqual([true, "Add"]);

  token.value = "token";
  token.oninput();
  token.value = "";
  token.oninput();
  expect(button.textContent).toBe("Add");

  token.value = "token";
  await p.submit();
  expect(p.writes()).toEqual(["PUT /action/api/mcp"]);
});

test("画面で欄を埋めたときは、トークンが空なら今までどおり OAuth でつなぐ。URL が名前だけを入れたときも同じ", async () => {
  for (const search of ["", "?enter=mcp-token&mcp-name=linear"]) {
    const p = openPage(search);
    p.els.get("mcp-name")!.value = "linear";
    p.els.get("mcp-url")!.value = "https://mcp.example.com/sse";
    expect([Boolean(p.els.get("mcp-token")!.required), p.els.get("mcp-add")!.textContent]).toEqual([false, "Connect"]);
    await p.submit();
    expect(p.writes()).toEqual(["POST /action/api/mcp/connect"]);
  }
});
