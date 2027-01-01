// t3 の画面の「Sign in」で agy に入れたログインの置き場（docs/09 の「定時の run で agy を使う」）。
// state.mjs（退避）、task.mjs（走らせる前の確認）、action-agy.mjs が使う
import { lstatSync, readdirSync, realpathSync } from "node:fs";

export const AGY_PROVIDERS = ".t3/userdata/providers/antigravity";
export const AGY_APP = "antigravity-acp";
export const AGY_TOKEN = `${AGY_APP}/antigravity-oauth-token`;
const KEPT = [AGY_TOKEN, `${AGY_APP}/cache/acp-auth-state.json`];

/** repo のコードが置いた symlink をたどると、ほかのファイルが退避に入る。途中も最後も symlink でないファイルだけを数える */
function plain(home, path) {
  try {
    return lstatSync(`${home}/${path}`).isFile() && realpathSync(`${home}/${path}`) === `${realpathSync(home)}/${path}`;
  } catch {
    return false;
  }
}

function instances(home) {
  try {
    return readdirSync(`${home}/${AGY_PROVIDERS}`)
      .sort()
      .map((id) => `${AGY_PROVIDERS}/${id}`)
      .filter((dir) => plain(home, `${dir}/${AGY_TOKEN}`))
      .sort((a, b) => lstatSync(`${home}/${b}/${AGY_TOKEN}`).mtimeMs - lstatSync(`${home}/${a}/${AGY_TOKEN}`).mtimeMs);
  } catch {
    return [];
  }
}

/** agy に --gemini_dir で渡す場所。ログインが無ければ null */
export function agyGeminiDir(home) {
  const [dir] = instances(home);
  return dir ? `${home}/${dir}` : null;
}

/** 退避に入れるファイル（home からの相対）。ログインが無ければ空 */
export const agyLoginFiles = (home) => instances(home).flatMap((dir) => KEPT.map((f) => `${dir}/${f}`).filter((f) => plain(home, f)));
