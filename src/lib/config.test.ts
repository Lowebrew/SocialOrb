import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { validateConfig } from "./config";

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

function issuesWith(env: Record<string, string | undefined>) {
  process.env = { ...saved, DATABASE_URL: "file:./x.db", SESSION_SECRET: "a-real-session-secret-that-is-long-enough", ...env };
  return validateConfig();
}

test("the public example encryption key is refused in production", () => {
  const issues = issuesWith({ NODE_ENV: "production", TOKEN_ENCRYPTION_KEY: "R9ul0QUUoxmEaoIiO7nTn+niegW4RktzKWE4wkkhtc4=" });
  assert.ok(issues.some((i) => i.level === "error" && /example value/.test(i.message)));
});

test("in development the example key is only a warning", () => {
  const issues = issuesWith({ NODE_ENV: "development", TOKEN_ENCRYPTION_KEY: "R9ul0QUUoxmEaoIiO7nTn+niegW4RktzKWE4wkkhtc4=" });
  assert.deepEqual(issues.map((i) => i.level), ["warn"]);
});

test("a real 32-byte key passes", () => {
  assert.deepEqual(issuesWith({ NODE_ENV: "production", TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") }), []);
});

test("email on without a sender address is a warning", () => {
  const key = Buffer.alloc(32, 7).toString("base64");
  const noFrom = issuesWith({ TOKEN_ENCRYPTION_KEY: key, SMTP_HOST: "smtp.example.com", MAIL_FROM: "", SMTP_USER: "" });
  assert.ok(noFrom.some((i) => i.level === "warn" && /MAIL_FROM/.test(i.message)));
  assert.deepEqual(issuesWith({ TOKEN_ENCRYPTION_KEY: key, SMTP_HOST: "smtp.example.com", MAIL_FROM: "a@example.com" }), []);
});

test("object storage for images needs a complete S3 config", () => {
  const key = Buffer.alloc(32, 7).toString("base64");
  const bad = issuesWith({ TOKEN_ENCRYPTION_KEY: key, MEDIA_STORAGE: "s3", S3_BUCKET: "b", S3_ACCESS_KEY_ID: "", S3_SECRET_ACCESS_KEY: "" });
  assert.ok(bad.some((i) => i.level === "error" && /S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY/.test(i.message)));
  assert.ok(issuesWith({ TOKEN_ENCRYPTION_KEY: key, MEDIA_STORAGE: "dropbox" }).some((i) => /must be "local" or "s3"/.test(i.message)));
  assert.deepEqual(issuesWith({ TOKEN_ENCRYPTION_KEY: key, MEDIA_STORAGE: "s3", S3_BUCKET: "b", S3_ACCESS_KEY_ID: "k", S3_SECRET_ACCESS_KEY: "s" }), []);
});
