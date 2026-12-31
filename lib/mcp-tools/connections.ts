// 外部の MCP と API トークンの道具（docs/06-mcp.md の同じ名前の節）
import type { AdminTool, Kit } from "./kit";

export type ConnectionBackend = object;

export function connectionTools(_kit: Kit, _backend: ConnectionBackend): AdminTool[] {
  return [];
}
