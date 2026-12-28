// 決まった命令の run の結果を読む画面。commit status のリンクの先で、/action の下なので人のログインでだけ届く（lib/access.ts）
import { defineHandler } from "void";
import { workspace } from "../../../durable-objects/workspace";
import { msg, pickLang, render } from "../../../lib/messages";
import { runPage } from "../../../lib/run-page";
import { RUN_ID } from "../../../lib/runs";

export const GET = defineHandler(async (c) => {
  const lang = pickLang(c.req.header("accept-language"));
  const id = c.req.param("id") ?? "";
  const v = RUN_ID.test(id) ? await workspace().taskRunView(id) : null;
  c.header("cache-control", "no-store");
  c.header("vary", "accept-language");
  if (!v) return c.text(render(msg("run_not_found"), lang), 404);
  c.header("x-frame-options", "DENY");
  c.header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'");
  c.header("referrer-policy", "no-referrer");
  return c.html(runPage(v.run, v.output, lang));
});
