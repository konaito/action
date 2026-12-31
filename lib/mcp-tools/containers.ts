// コンテナの道具（docs/06-mcp.md の同じ名前の節）
import type { AdminTool, Kit } from "./kit";

export type ContainerBackend = object;

export function containerTools(_kit: Kit, _backend: ContainerBackend): AdminTool[] {
  return [];
}
