// session 模块公共工具方法

export const DEFAULT_SUMMARIZE_LIMIT = 2048;

/** 把工具参数或结果截断成可传输的摘要，避免超大输出塞满事件流或前端内存 */
export function summarizeValue(value: unknown, limit = DEFAULT_SUMMARIZE_LIMIT): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  let text: string;
  try {
    text = typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    return "[unserializable]";
  }
  return text.length > limit ? text.slice(0, limit) + "…" : text;
}
