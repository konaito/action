// 決まった命令の run の開始。検査と受け付けは POST /api/runs と同じ parseRunRequest と createRun を通す
import { z } from "zod";
import { msg } from "../messages";
import { parseRunRequest, publicRun } from "../runs";
import type { RunsBackend } from "../mcp";
import { looksLikeCredential } from "../secret-values";
import { attempt, changed, repoArg, tool, type AdminTool, type Kit } from "./kit";

export type TaskRunBackend = Pick<RunsBackend, "createRun">;

export function taskRunTools({ who, origin, lang, ok, failed }: Kit, backend: TaskRunBackend): AdminTool[] {
  return [
    tool({
      name: "start_task_run",
      title: "Start a task run",
      description:
        "Run one of the commands that the repository defines in .action/tasks.json on its default branch (the same as POST /api/runs with task). The command comes from that file, never from this call. It may change things outside the repository, such as sending mail or deploying. Returns immediately with a queued run; follow it with get_run.",
      inputSchema: z.object({
        repo: repoArg,
        task: z.string().describe("Task name from .action/tasks.json"),
        input: z.string().optional().describe("Short value passed to the command as ACTION_TASK_INPUT (1 to 256 printable ASCII). Not for keys, tokens or passwords: those are refused"),
        sha: z.string().optional().describe("40-digit commit id passed to the command as ACTION_TASK_SHA"),
        source: z.string().optional().describe("Short label to filter runs by later"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      run: async (args) => {
        if (args.input !== undefined && looksLikeCredential(args.input)) return failed(msg("mcp_input_secret"));
        const req = parseRunRequest(args, who.repo);
        if ("error" in req) return failed(req.error);
        const r = await attempt({ repo: req.repo, task: req.task }, () => backend.createRun(req, who.id, null));
        const run = r.run && publicRun(r.run, origin, lang);
        if (r.error || !run) {
          const refused = failed(r.error ?? `status ${r.status}`, run ? { run } : {});
          return r.failedRun ? changed({ repo: args.repo, task: req.task, run: r.failedRun, failed: true }, refused) : refused;
        }
        return changed({ repo: r.run!.repo, task: req.task, run: r.run!.id }, ok({ run }));
      },
    }),
  ];
}
