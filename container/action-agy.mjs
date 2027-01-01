// 定時の task が agy を呼ぶ口（action-agy）。t3 の画面から入れたログインを指して、画面なしで agy を動かす（docs/09）。
// agy 1.5.32 は、--print-timeout を過ぎても終わらないことがあり、返事が空のまま終了コード0になることがあり、
// ログインが無いと60秒コードの入力を待つ。この3つをここで失敗にする
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { AGY_APP, agyGeminiDir } from "./agy-login.mjs";

const HOME = process.env.AGENT_CLOUD_HOME ?? "/home/node";
const SIGNED_OUT = 77;
const TIMED_OUT = 124;
const DEFAULT_SECONDS = 600;
const OUTPUT_MAX = 8 * 1024 * 1024;
const PROMPT = /^(-p|--print|--prompt)(=|$)/;
const OWNED = /^--?(gemini_dir|app_data_dir|gemini-dir|app-data-dir)(=|$)/;
const AUTH = /authentication (required|failed|timed out)/i;

const say = (text) => process.stderr.write(`action app: ${text}\n`);
function signedOut() {
  if (process.env.ACTION_AGY_MARK) writeFileSync(process.env.ACTION_AGY_MARK, "");
  say("agy is not signed in or its sign-in has expired. Open the agy sign-in container on the action page and sign in again");
  process.exit(SIGNED_OUT);
}

const args = process.argv.slice(2);
// 先頭が - でなければ agy の命令（login、logout、update など）で、ログインや置き場を変えうる
if (!args[0]?.startsWith("-") || !args.some((a) => PROMPT.test(a)) || args.some((a) => OWNED.test(a))) {
  say('usage: action-agy [agy flags] -p "prompt"');
  process.exit(2);
}
const dir = agyGeminiDir(HOME);
if (!dir) signedOut();

const asked = Number(process.env.ACTION_AGY_TIMEOUT);
const seconds = Number.isFinite(asked) && asked > 0 ? asked : DEFAULT_SECONDS;
const child = spawn("agy", [`--gemini_dir=${dir}`, `--app_data_dir=${AGY_APP}`, ...(args.some((a) => a.startsWith("--print-timeout")) ? [] : [`--print-timeout=${Math.ceil(seconds)}s`]), ...args], {
  stdio: ["ignore", "pipe", "pipe"],
});
const out = [];
const err = [];
let size = 0;
let why = null;
// agy が残した子が出力をつかんでいると close が来ないので、agy が終わったら少し待って読むのをやめる
const release = () =>
  setTimeout(() => {
    child.stdout.destroy();
    child.stderr.destroy();
  }, 2000).unref();
const end = (reason) => {
  why ??= reason;
  child.kill("SIGKILL");
};
const take = (into) => (chunk) => {
  size += chunk.length;
  if (size > OUTPUT_MAX) return end("too-large");
  into.push(chunk);
  if (into === err && AUTH.test(Buffer.concat(err).toString("utf8"))) end("auth");
};
child.stdout.on("data", take(out));
child.stderr.on("data", take(err));
const limit = setTimeout(() => end("timeout"), seconds * 1000);
for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => end("stopped"));
child.on("error", () => {
  say("could not start agy");
  process.exit(127);
});
child.on("exit", () => {
  clearTimeout(limit);
  release();
});
child.on("close", (code) => {
  // 認証の出力は、ログインの URL を含むので出さない
  if (why === "auth") signedOut();
  process.stderr.write(Buffer.concat(err));
  const text = Buffer.concat(out);
  process.stdout.write(text);
  let exit = code ?? 1;
  if (why === "timeout") {
    say(`agy did not finish within ${seconds} seconds`);
    exit = TIMED_OUT;
  } else if (why) exit = 1;
  else if (exit === 0 && !text.toString("utf8").trim()) {
    say("agy ended without a response");
    exit = 1;
  }
  process.exitCode = exit;
});
