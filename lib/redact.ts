const TOKEN = /(sk-ant-|github_pat_|gh[a-z]_)[A-Za-z0-9_-]+/g;
// GitHub の installation token は ghs_<app id>_<JWT> の形があり、JWT は . で区切られる
// https://github.blog/changelog/2026-04-24-notice-about-upcoming-new-format-for-github-app-installation-tokens/
const DOTTED = /ghs_[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*/g;
const dropJwt = (m: string) => (m.includes(".") && /ghs_\d+_|eyJ/.test(m) ? m.slice(0, m.indexOf(".")) : m);

/** ログと画面に出す文の最後の守り。値が混ざる道は作っていないが、外の道具のエラーの文に入っていても出さない */
export const redact = (s: string) => s.replace(DOTTED, dropJwt).replace(TOKEN, "$1…");
/** ログに出す英語の文 */
export const message = (e: unknown) => redact(e instanceof Error ? e.message : String(e)).slice(0, 500);
