import { z } from "zod";
import type { AuditEntry } from "../mcp-audit";
import type { Kit } from "./kit";

export type AuditBackend = { auditLog(limit: number): Promise<AuditEntry[]> };

export function auditTools({ s, ok }: Kit, backend: AuditBackend) {
  s.registerTool(
    "list_audit_log",
    {
      title: "List changes made through MCP",
      description: "List what the MCP tools of the action app changed, newest first: time (Unix ms), connection (via: oauth for the owner's sign-in, or an API token id), client, tool, repository, and the variable, task or run. No values and no inputs. Only the last 200 are kept.",
      inputSchema: z.object({ limit: z.number().int().min(1).max(200).default(50) }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ limit }) => ok({ entries: await backend.auditLog(limit) }),
  );
}
