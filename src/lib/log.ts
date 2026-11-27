// Server logging. Human-readable lines by default; LOG_FORMAT=json emits one JSON
// object per line ({ time, level, scope, msg, ...fields }) for log collectors
// (Loki, Datadog, CloudWatch, …). Errors are flattened to message + stack.

type Level = "info" | "warn" | "error";
type Fields = Record<string, unknown>;

function flatten(fields: Fields): Fields {
  const out: Fields = {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = v instanceof Error ? { message: v.message, stack: v.stack } : v;
  }
  return out;
}

function emit(level: Level, scope: string, msg: string, fields?: Fields): void {
  const write = level === "error" ? console.error : level === "warn" ? console.warn : console.log;
  if (process.env.LOG_FORMAT === "json") {
    write(JSON.stringify({ time: new Date().toISOString(), level, scope, msg, ...(fields ? flatten(fields) : {}) }));
    return;
  }
  const extra = fields
    ? " " +
      Object.entries(fields)
        .map(([k, v]) => `${k}=${v instanceof Error ? v.message : typeof v === "string" ? v : JSON.stringify(v)}`)
        .join(" ")
    : "";
  write(`[${scope}] ${msg}${extra}`);
  if (level === "error" && fields) {
    for (const v of Object.values(fields)) if (v instanceof Error && v.stack) write(v.stack);
  }
}

export function logger(scope: string) {
  return {
    info: (msg: string, fields?: Fields) => emit("info", scope, msg, fields),
    warn: (msg: string, fields?: Fields) => emit("warn", scope, msg, fields),
    error: (msg: string, fields?: Fields) => emit("error", scope, msg, fields),
  };
}
