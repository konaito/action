// 本人の接続だけに出す道具の登録簿。lib/mcp.ts は、本人の接続のときだけ registerAdminTools を呼ぶ。
// 群を足すときは、群のファイルに道具と backend の型を書く。このファイルは変えない
import type { McpServer } from "@modelcontextprotocol/server";
import type { AuditChange, AuditEntry } from "../mcp-audit";
import { auditTools, type AuditBackend } from "./audit";
import { connectionTools, type ConnectionBackend } from "./connections";
import { containerTools, type ContainerBackend } from "./containers";
import { historyTools, type HistoryBackend } from "./history";
import { keyTools, type KeyBackend } from "./keys";
import type { AdminTool, Kit } from "./kit";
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

export const adminTools = (kit: Kit, backend: AdminBackend): AdminTool[] => [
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

export function registerAdminTools(s: McpServer, kit: Kit, backend: AdminBackend, record: (change: AuditChange) => Promise<void>) {
  for (const { name, run, ...config } of adminTools(kit, backend)) {
    s.registerTool(name, config, async (args) => {
      const { change, ...result } = await run(args);
      if (change) await record({ tool: name, ...change });
      return result;
    });
  }
}
