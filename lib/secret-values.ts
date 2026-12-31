// MCP の道具の引数に来た名前と値が、秘密と見えるかを決める（docs/06-mcp.md の「秘密の値」）。
// 見分けは推定である。迷う形は秘密とみなし、持ち主が画面の欄で入れる
const KNOWN =
  /sk-[A-Za-z0-9_-]{16,}|(sk|rk)_(live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{22,}|glpat-[A-Za-z0-9_-]{20,}|yon_[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{30,}|hf_[A-Za-z0-9]{30,}|xox[abeoprs]-[A-Za-z0-9-]{10,}|A[KS]IA[0-9A-Z]{16}|AIza[A-Za-z0-9_-]{30,}|ya29\.[A-Za-z0-9_-]{20,}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY|\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/;
/** 利用者名かパスワードの入った URL、値をそのまま持つ webhook と問い合わせの値 */
const URL_SECRET = /[a-z][a-z0-9+.-]*:\/\/[^\s/?#@]*@|hooks\.slack\.com\/|discord(app)?\.com\/api\/webhooks\/|[?&](access_?token|token|key|api_?key|secret|sig|signature|password|auth)=/i;
const NAME = /KEY|TOKEN|SECRET|PASS|PWD|CRED|AUTH|COOKIE|SESSION|PRIVATE|SALT|SIGN|CERT|DSN|WEBHOOK|DATABASE|CONN|LICENSE|(^|_)(PIN|OTP|SAS)(_|$)/i;

/** 決まった形の鍵とトークン。ID や commit の SHA も運ぶ引数（task の input）には、これだけを当てる */
export const looksLikeCredential = (value: string) => KNOWN.test(value) || URL_SECRET.test(value);

/** 長くて、空白が無く、英字と数字が混ざり、文字の偏りが小さい塊。形を知らない鍵を拾う */
function looksRandom(value: string): boolean {
  return value.split(/[\s,;:=/."'@]+/).some((part) => {
    if (/^[0-9a-f]{32,}$/i.test(part)) return true;
    if (part.length < 20 || !/[A-Za-z]/.test(part) || !/[0-9]/.test(part)) return false;
    const counts = new Map<string, number>();
    for (const c of part) counts.set(c, (counts.get(c) ?? 0) + 1);
    let bits = 0;
    for (const n of counts.values()) bits -= (n / part.length) * Math.log2(n / part.length);
    return bits > 3.5;
  });
}

export const looksSecret = (name: string, value: string) => NAME.test(name) || looksLikeCredential(value) || looksRandom(value);
