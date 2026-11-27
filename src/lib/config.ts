// Startup configuration validation. Catches missing/weak secrets before they cause
// confusing runtime failures. In production a hard error aborts boot; in development
// we log warnings so the app still runs with the .env defaults.

import { logger } from "@/lib/log";

export interface ConfigIssue {
  level: "error" | "warn";
  message: string;
}

// The key committed in .env.example (public, so never valid in production).
const EXAMPLE_TOKEN_KEY = "R9ul0QUUoxmEaoIiO7nTn+niegW4RktzKWE4wkkhtc4=";

export function validateConfig(): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  const prod = process.env.NODE_ENV === "production";

  if (!process.env.DATABASE_URL) {
    issues.push({ level: "error", message: "DATABASE_URL is not set." });
  }

  const secret = process.env.SESSION_SECRET;
  if (!secret) {
    issues.push({ level: "error", message: "SESSION_SECRET is not set." });
  } else if (secret.length < 32) {
    issues.push({ level: prod ? "error" : "warn", message: "SESSION_SECRET should be at least 32 chars." });
  } else if (secret.includes("dev-only")) {
    issues.push({ level: prod ? "error" : "warn", message: "SESSION_SECRET is still the example value — generate a real one." });
  }

  const key = process.env.TOKEN_ENCRYPTION_KEY;
  if (!key) {
    issues.push({ level: "error", message: "TOKEN_ENCRYPTION_KEY is not set." });
  } else {
    const bytes = Buffer.from(key, "base64").length;
    if (bytes !== 32) {
      issues.push({ level: "error", message: `TOKEN_ENCRYPTION_KEY must decode to 32 bytes (got ${bytes}).` });
    } else if (key === EXAMPLE_TOKEN_KEY) {
      // The value shipped in .env.example is public — tokens encrypted with it aren't protected.
      issues.push({ level: prod ? "error" : "warn", message: "TOKEN_ENCRYPTION_KEY is still the example value — generate a real one." });
    }
  }

  // Object storage: images in S3 need a complete S3 config, or uploads fail.
  if (process.env.MEDIA_STORAGE === "s3") {
    const missing = ["S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"].filter((k) => !process.env[k]?.trim());
    if (missing.length) issues.push({ level: "error", message: `MEDIA_STORAGE=s3 needs ${missing.join(", ")}.` });
  } else if (process.env.MEDIA_STORAGE && process.env.MEDIA_STORAGE !== "local") {
    issues.push({ level: "error", message: `MEDIA_STORAGE must be "local" or "s3" (got "${process.env.MEDIA_STORAGE}").` });
  }

  // Email is optional; when it's on, mail needs a sender address.
  if (process.env.SMTP_HOST?.trim() && !process.env.MAIL_FROM?.trim() && !process.env.SMTP_USER?.trim()) {
    issues.push({ level: "warn", message: "SMTP_HOST is set but MAIL_FROM isn't — set the address emails come from." });
  }

  return issues;
}

// Logs issues; throws in production if any are errors. Call once at startup.
export function assertConfig(): void {
  const issues = validateConfig();
  const log = logger("config");
  for (const i of issues) {
    if (i.level === "error") log.error(i.message);
    else log.warn(i.message);
  }
  const errors = issues.filter((i) => i.level === "error");
  if (errors.length && process.env.NODE_ENV === "production") {
    throw new Error(`Refusing to start: ${errors.length} configuration error(s). See logs above.`);
  }
}
