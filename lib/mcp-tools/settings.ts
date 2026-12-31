// 設定、既定のモデル、鍵の有無の道具（docs/06-mcp.md の同じ名前の節）
import type { AdminTool, Kit } from "./kit";

export type SettingBackend = object;

export function settingTools(_kit: Kit, _backend: SettingBackend): AdminTool[] {
  return [];
}
