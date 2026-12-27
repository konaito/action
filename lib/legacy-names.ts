// 製品の名前が Yonabe だったときの名前のうち、保存した物が今も指しているので受け続けるもの（#113）。
// 古い名前を置いてよい場所は、このファイルと、test/legacy-names.test.ts の一覧にある場所だけである

const LEGACY_LINK = /^\/yonabe(\/links\/[^/]+)?$/;
const LEGACY_SANDBOX_CLASS = "YonabeSandbox";

/**
 * setup が設定に書く Durable Object のクラス名。前の版の setup はクラス名を設定に書かなかったので、
 * Worker がもうあって設定に名前が無い導入は、前の既定で入れた導入である。前の既定を書いて、既定が変わってもクラスを変えない。
 * Void は、クラスの改名と削除の移行を出さない
 */
export const sandboxClassToKeep = (written: string | undefined, installed: boolean, fresh: string): string => written ?? (installed ? LEGACY_SANDBOX_CLASS : fresh);

/** 名前を変える前の会話には、古い道のリンクが残っている。1行目の目印（client/chat.js の MARKER）と、Claude が書いた画面へのリンクである。その行き先の、新しい道。ほかの要求は null */
export function movedLink(req: Request): string | null {
  const url = new URL(req.url);
  const link = req.method === "GET" ? LEGACY_LINK.exec(url.pathname) : null;
  return link && `/action${link[1] ?? ""}${url.search}`;
}
