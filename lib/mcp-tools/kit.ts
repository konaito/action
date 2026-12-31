// MCP の管理の道具を領域ごとのファイルに分けるための土台。
// 群は道具の定義を返すだけで、本人の接続だけに出す判定、注釈、変更の記録は、登録する側（lib/mcp-tools/index.ts）が掛ける
import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { AuditChange } from "../mcp-audit";
import { render, type Text, type Lang } from "../messages";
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

/** 変える呼び出しを包む。呼んだ先が途中で投げても変えた分が記録に残るように、登録する側が捕まえて記録する */
export class Unfinished extends Error {
  constructor(
    readonly change: NonNullable<ToolResult["change"]>,
    cause: unknown,
  ) {
    super("unfinished", { cause });
  }
}
export async function attempt<T>(change: NonNullable<ToolResult["change"]>, f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (e) {
    throw new Unfinished(change, e);
  }
}

/** 文字列は、コンテナのコマンドの出力とパスを含みうる。code のある文も、引数に文字列があれば同じなので、組み立てずに code だけを返す */
export const fromCode = (e: Text): boolean => typeof e !== "string" && Object.values(e.args ?? {}).every((a) => typeof a === "number" || (typeof a === "object" && fromCode(a)));
export const errorOf = (e: Text | null, lang: Lang) =>
  e === null ? null : { code: typeof e === "string" ? null : e.code, message: fromCode(e) ? render(e, lang) : "Details are on the action page" };

export const repoArg = z.string().regex(/^[\w.-]+\/[\w.-]+$/, "owner/repo").describe("GitHub repository as owner/repo");
