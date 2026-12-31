// GitHub と Claude の鍵の道具（docs/06-mcp.md の同じ名前の節）
import type { AdminTool, Kit } from "./kit";

export type KeyBackend = object;

export function keyTools(_kit: Kit, _backend: KeyBackend): AdminTool[] {
  return [];
}
