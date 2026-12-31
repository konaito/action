// MCP の道具を領域ごとのファイルに分けるための土台。lib/mcp.ts が要求ごとに1つ作る
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { AuditChange } from "../mcp-audit";
import type { Text, Lang } from "../messages";
import type { Caller } from "../runs-auth";

export type Kit = {
  s: McpServer;
  who: Caller;
  origin: string;
  lang: Lang;
  ok(value: object): CallToolResult;
  failed(error: Text, extra?: object): CallToolResult;
  /** 変えた後に呼ぶ。記録に失敗しても、道具の結果は変えない */
  record(change: AuditChange): Promise<void>;
};

export const repoArg = z.string().regex(/^[\w.-]+\/[\w.-]+$/, "owner/repo").describe("GitHub repository as owner/repo");
