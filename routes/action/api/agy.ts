// 定時の task が使う agy のログインの台（docs/09）。GET は台を起こさない。POST の open はその repo の台を起こし、stop は保存して止める。
// /action/api/ の下なので、人のログインでだけ届く（lib/access.ts）
import { defineHandler } from "void";
import { workspace } from "../../../durable-objects/workspace";
import { errorBody, msg, pickLang, render } from "../../../lib/messages";
import { parseRepo } from "../../../lib/github";

export const GET = defineHandler(async (c) => {
  const lang = pickLang(c.req.header("accept-language"));
  c.header("cache-control", "no-store");
  const repos = await workspace().agyView();
  return c.json({ repos: repos.map((x) => ({ ...x, error: x.error ? render(x.error, lang) : null })) });
});

export const POST = defineHandler(async (c) => {
  const lang = pickLang(c.req.header("accept-language"));
  c.header("cache-control", "no-store");
  const body = (await c.req.json().catch(() => null)) as { repo?: unknown; action?: unknown } | null;
  const repo = parseRepo(body?.repo);
  if (!repo || (body?.action !== "open" && body?.action !== "stop")) return c.json(errorBody(msg("repo_invalid"), lang), 400);
  const r = await (body.action === "open" ? workspace().openAgy(repo) : workspace().stopAgy(repo));
  return r.ok ? c.json({ ok: true }, 202) : c.json(errorBody(r.error, lang), 409);
});
