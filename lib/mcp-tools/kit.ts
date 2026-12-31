// MCP の管理の道具を領域ごとのファイルに分けるための土台。
// 群は道具の定義を返すだけで、本人の接続だけに出す判定、注釈、変更の記録は、登録する側（lib/mcp-tools/index.ts）が掛ける
import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { AuditChange } from "../mcp-audit";
import type { Text, Lang } from "../messages";
import type { Caller } from "../runs-auth";

export type Kit = {
  who: Caller;
  origin: string;
  lang: Lang;
  ok(value: object): CallToolResult;
  failed(error: Text, extra?: object): CallToolResult;
};

export type ToolResult = CallToolResult & { change?: Omit<AuditChange, "tool"> };

/** 何かを変えた回の答え。change は変更の記録に残り、道具の答えには入らない。値と input は入れない */
export const changed = (change: NonNullable<ToolResult["change"]>, result: CallToolResult): ToolResult => ({ ...result, change });

export type AdminTool = {
  name: string;
  title: string;
  description: string;
  inputSchema: z.ZodObject;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
  run(args: unknown): Promise<ToolResult>;
};

export function tool<S extends z.ZodObject>(t: Omit<AdminTool, "inputSchema" | "run"> & { inputSchema: S; run(args: z.output<S>): Promise<ToolResult> }): AdminTool {
  return t as unknown as AdminTool;
}

export const repoArg = z.string().regex(/^[\w.-]+\/[\w.-]+$/, "owner/repo").describe("GitHub repository as owner/repo");
