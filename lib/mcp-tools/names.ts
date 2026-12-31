// MCP の答えの名前の項目だけに使う伏せ字（docs/06-mcp.md の「応答の伏せ字」）
import { redact } from "../redact";

export const NAME_FIELDS = new Set(["name", "repo", "owner", "branch", "base", "task", "tool", "server", "allow", "newlyAllowed", "newlyAllowedWrites", "newlyDisallowed", "url", "enterAt", "openAt"]);

/** flight_tracker の ght_ のように、英字の後ろで小文字だけが短く続く形 */
const INSIDE_A_WORD = /(?<=[A-Za-z])gh[a-z]_(?=[a-z_-]{1,35}(?![A-Za-z0-9_-]))/g;

export const redactName = (s: string) => {
  const rest = s.replace(INSIDE_A_WORD, "");
  return redact(rest) === rest ? s : redact(s);
};
