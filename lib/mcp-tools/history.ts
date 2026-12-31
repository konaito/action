// 履歴の会話、つなぎ、変更の案の道具（docs/06-mcp.md の同じ名前の節）
import type { AdminTool, Kit } from "./kit";

export type HistoryBackend = object;

export function historyTools(_kit: Kit, _backend: HistoryBackend): AdminTool[] {
  return [];
}
