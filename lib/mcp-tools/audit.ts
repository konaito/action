import { z } from "zod";
import type { AuditEntry } from "../mcp-audit";
import { tool, type AdminTool, type Kit } from "./kit";

export type AuditBackend = { auditLog(limit: number): Promise<AuditEntry[]> };

export function auditTools({ ok }: Kit, backend: AuditBackend): AdminTool[] {
  return [
    tool({
      name: "list_audit_log",
      title: "List changes made through MCP",
      description: "List what the MCP tools of the action app changed, newest first: time (Unix ms), connection (via: oauth for the owner's sign-in, or an API token id), client, tool, and what it changed (repository, name, task or run, when there is one). failed is true when the call did not finish: something may or may not have changed. No values and no inputs. Only the last 200 are kept.",
      inputSchema: z.object({ limit: z.number().int().min(1).max(200).default(50) }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      run: async ({ limit }) => ok({ entries: await backend.auditLog(limit) }),
    }),
  ];
}
