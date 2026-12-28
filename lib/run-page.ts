import { document, esc } from "./link-page";
import { render, runText, type Lang } from "./messages";
import { isActive, type Run, type TaskOutput } from "./runs";

const CSS = `main { max-width: 960px; }
pre { margin: 0 0 16px; padding: 16px; border: 1px solid var(--border); border-radius: 6px; font: 13px/1.5 ui-monospace, Menlo, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
`;

/** commit status のリンクから開く画面（docs/04 の「結果を commit に書く」）。隔離した命令の出力は信用できない文なので、script を使わず escape して出す */
export function runPage(r: Pick<Run, "id" | "repo" | "task" | "state" | "error">, output: TaskOutput | null, lang: Lang): string {
  const t = runText(lang);
  const title = esc(t.title.replace(/\{(repo|task)\}/g, (_, k: "repo" | "task") => r[k] ?? ""));
  const shown = output?.tail ? `<h2 class="sub">${t.output}</h2>\n${output.truncated ? `<p class="sub">${t.truncated}</p>\n` : ""}<pre>${esc(output.tail)}</pre>` : `<p class="sub">${isActive(r) ? t.not_yet : t.none}</p>`;
  return document(
    lang,
    title,
    `<main data-state="${r.state}">
<h1>${title}</h1>
<p>${t[r.state]}</p>
${r.error ? `<p class="error">${esc(render(r.error.message, lang))}</p>` : ""}
${shown}
<p class="sub">${esc(r.id)}</p>
</main>
`,
    CSS,
  );
}
