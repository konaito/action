// 本人の接続だけに出す道具の登録簿。lib/mcp.ts は、本人の接続のときだけ registerAdminTools を呼ぶ。
// 群を足すときは、群のファイルに道具と backend の型を書く。このファイルは変えない
import type { McpServer } from "@modelcontextprotocol/server";
import type { CallToolResult } from "@modelcontextprotocol/server";
import type { AuditChange, AuditEntry } from "../mcp-audit";
import { msg, type Text } from "../messages";
import { redact } from "../redact";
import { hideValues } from "../transcript";
import { auditTools, type AuditBackend } from "./audit";
import { connectionTools, type ConnectionBackend } from "./connections";
import { containerTools, type ContainerBackend } from "./containers";
import { historyTools, type HistoryBackend } from "./history";
import { keyTools, type KeyBackend } from "./keys";
import { Unfinished, type AdminTool, type Kit, type ToolResult } from "./kit";
import { NAME_FIELDS, redactName } from "./names";
import { repoEnvTools, type RepoEnvBackend } from "./repo-env";
import { runOutputTools, type RunOutputBackend } from "./run-output";
import { settingTools, type SettingBackend } from "./settings";
import { taskRunTools, type TaskRunBackend } from "./task-runs";

export type AdminBackend = TaskRunBackend &
  RunOutputBackend &
  RepoEnvBackend &
  ContainerBackend &
  SettingBackend &
  KeyBackend &
  ConnectionBackend &
  HistoryBackend &
  AuditBackend & { recordAudit(entry: Omit<AuditEntry, "at">): Promise<void> };

const shown = (v: unknown) => hideValues(v, (key) => (NAME_FIELDS.has(key) ? redactName : redact));

/** 答えに出る文字列は、成功も失敗も、ここで全部伏せ字を通す */
const guarded = (kit: Kit): Kit => ({
  ...kit,
  ok: (value) => kit.ok(shown(value) as object),
  failed: (error, extra) => kit.failed(shown(error) as Text, extra && (shown(extra) as object)),
});

export const adminTools = (plain: Kit, backend: AdminBackend): AdminTool[] => {
  const kit = guarded(plain);
  return [
    ...taskRunTools(kit, backend),
    ...runOutputTools(kit, backend),
    ...repoEnvTools(kit, backend),
    ...containerTools(kit, backend),
    ...settingTools(kit, backend),
    ...keyTools(kit, backend),
    ...connectionTools(kit, backend),
    ...historyTools(kit, backend),
    ...auditTools(kit, backend),
  ];
};

export function registerAdminTools(s: McpServer, kit: Kit, backend: AdminBackend, record: (change: AuditChange) => Promise<void>) {
  for (const { name, run, ...config } of adminTools(kit, backend)) {
    s.registerTool(name, config, async (args): Promise<CallToolResult> => {
      let done: ToolResult;
      try {
        done = await run(args);
      } catch (e) {
        const cause = e instanceof Unfinished ? e.cause : e;
        console.warn(`mcp tool failed: ${name}: ${cause instanceof Error ? cause.name : "error"}`);
        if (!(e instanceof Unfinished)) return kit.failed(msg("mcp_read_failed"));
        await record({ tool: name, ...e.change, failed: true });
        return kit.failed(msg("mcp_tool_failed"));
      }
      const { change, ...result } = done;
      if (change) await record({ tool: name, ...change });
      return result;
    });
  }
}
