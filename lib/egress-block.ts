// コンテナの外向きの通信のうち、Worker が断るもの（docs/06-mcp.md の「コンテナから届かないこと」）。
// - 自分のホストの /api/mcp と下の道。信用できない文を読むエージェントが、本人の権限の道具を呼べないようにする。
//   ほかの道は、公開先に送り直す。送り直しが Access を通るように compatibility flag の global_fetch_strictly_public を付ける（本番では未確認）
// - claude.ai のコネクタの中継。本人が Claude.ai にログインしたコンテナから、claude.ai に足した action のコネクタを呼べないようにする
import { GATEWAY_HEADER } from "./mcp-servers";

export const REFUSED_HOSTS = ["mcp-proxy.anthropic.com"] as const;

/**
 * Cloudflare が受ける HTTPS のポート（developers.cloudflare.com/fundamentals/reference/network-ports/）。intercept はポートごとに登録する。
 * http の 80 以外のポートは、登録しても手元の workerd が回さないので登録しない。管理の道具は http の要求に出さない（isAdminRequest）
 */
const HTTPS_PORTS = [443, 2053, 2083, 2087, 2096, 8443];

const canonical = (host: string) => host.toLowerCase().replace(/\.+$/, "");

/** 公開先（PUBLIC_ORIGIN）のホスト名。分からなければ null */
export function ownHost(origin: unknown): string | null {
  if (typeof origin !== "string" || !origin) return null;
  try {
    return canonical(new URL(origin).hostname) || null;
  } catch {
    return null;
  }
}

/**
 * 管理の道具を出してよい形で届いた要求か。コンテナから回せるのは TCP の上の HTTPS と http だけなので、公開先のホストに
 * https で、末尾のドットを付けず、HTTP/3（UDP）でなく届いた要求に限る。公開先が分からなければ false
 */
export const isAdminRequest = (req: Request, origin: unknown): boolean => {
  const url = new URL(req.url);
  const protocol = (req as Request & { cf?: { httpProtocol?: unknown } }).cf?.httpProtocol;
  return url.protocol === "https:" && url.hostname === ownHost(origin) && protocol !== "HTTP/3";
};

type Intercepts = {
  interceptOutboundHttps(target: string, binding: Fetcher): Promise<void>;
  interceptOutboundHttp(target: string, binding: Fetcher): Promise<void>;
};

/**
 * 断るホストと公開先を、Worker に回す。コンテナを start する前に呼ぶ。
 * workerd の照合はホスト名の末尾のドットを落とさないので、ドットを付けた名前も登録する。この形は Cloudflare の文書に無いので、
 * 登録できなくてもコンテナは起こす
 */
export async function interceptRefused(container: Intercepts, handler: Fetcher, origin: unknown): Promise<void> {
  const own = ownHost(origin);
  for (const host of [...REFUSED_HOSTS, ...(own ? [own] : [])]) {
    for (const port of HTTPS_PORTS) await container.interceptOutboundHttps(port === 443 ? host : `${host}:${port}`, handler);
    await container.interceptOutboundHttp(host, handler);
    try {
      await container.interceptOutboundHttps(`${host}.`, handler);
      await container.interceptOutboundHttp(`${host}.`, handler);
    } catch (e) {
      console.warn(`egress intercept with a trailing dot not registered: ${e instanceof Error ? e.message : "error"}`);
    }
  }
}

/** /api/mcp とその下か。符号化、区切りの重ね方、. と .. 、大文字で書き分けても当てる。読めない道も当てる */
export function isRefusedPath(pathname: string): boolean {
  let path = pathname;
  for (let i = 0; i < 3; i++) {
    let next: string;
    try {
      next = decodeURIComponent(path);
    } catch {
      return true;
    }
    if (next === path) break;
    path = next;
  }
  const parts: string[] = [];
  for (const p of path.replace(/\\/g, "/").split("/")) {
    if (p === "" || p === ".") continue;
    if (p === "..") parts.pop();
    else parts.push(p.toLowerCase());
  }
  return parts[0] === "api" && parts[1] === "mcp";
}

const refused = (why: string) => new Response(`action app: ${why}\n`, { status: 403 });

/**
 * コンテナからの要求が、断るホストか公開先に向いていれば答えを返す。ほかは null。
 * 送り直す要求には中継の印を付け、/api/mcp が管理の道具を出さないようにする
 */
export async function answerRefused(req: Request, origin: unknown, send: (req: Request) => Promise<Response> = (r) => fetch(r)): Promise<Response | null> {
  const url = new URL(req.url);
  const host = canonical(url.hostname);
  if ((REFUSED_HOSTS as readonly string[]).includes(host)) return refused("claude.ai connectors cannot be used from the container");
  const own = ownHost(origin);
  if (own === null || host !== own) return null;
  if (isRefusedPath(url.pathname)) return refused("the MCP server of this action app cannot be used from the container");
  url.hostname = own;
  const next = new Request(url, req);
  next.headers.set(GATEWAY_HEADER, "1");
  return send(new Request(next, { redirect: "manual" }));
}
