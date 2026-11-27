// Minimal S3-compatible object storage client (AWS S3, Cloudflare R2, Backblaze B2,
// MinIO, …) over fetch with SigV4 signing (aws4fetch). Used for uploaded images
// (MEDIA_STORAGE=s3) and off-box backups. Not "server-only": scripts use it too.
//
//   S3_BUCKET             bucket name (required to enable)
//   S3_ACCESS_KEY_ID      access key
//   S3_SECRET_ACCESS_KEY  secret key
//   S3_REGION             region (AWS: e.g. us-east-1; R2: auto). Default us-east-1
//   S3_ENDPOINT           custom endpoint (R2/B2/MinIO); default AWS for the region
//   S3_FORCE_PATH_STYLE   "true" = https://endpoint/bucket/key (default with S3_ENDPOINT)

import { AwsClient } from "aws4fetch";

export interface S3Config {
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  endpoint: string;
  pathStyle: boolean;
}

export function s3ConfigFromEnv(env: NodeJS.ProcessEnv = process.env): S3Config | null {
  const bucket = env.S3_BUCKET?.trim();
  if (!bucket) return null;
  const region = env.S3_REGION?.trim() || "us-east-1";
  const custom = env.S3_ENDPOINT?.trim().replace(/\/+$/, "");
  return {
    bucket,
    accessKeyId: env.S3_ACCESS_KEY_ID?.trim() ?? "",
    secretAccessKey: env.S3_SECRET_ACCESS_KEY ?? "",
    region,
    endpoint: custom || `https://s3.${region}.amazonaws.com`,
    pathStyle: env.S3_FORCE_PATH_STYLE ? env.S3_FORCE_PATH_STYLE === "true" : Boolean(custom),
  };
}

const decodeXml = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

export class S3Store {
  private aws: AwsClient;
  constructor(private cfg: S3Config) {
    this.aws = new AwsClient({
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
      region: cfg.region,
      service: "s3",
      retries: 3,
    });
  }

  private base(): string {
    const u = new URL(this.cfg.endpoint);
    return this.cfg.pathStyle ? `${u.origin}/${this.cfg.bucket}` : `${u.protocol}//${this.cfg.bucket}.${u.host}`;
  }

  private url(key: string): string {
    return `${this.base()}/${key.split("/").map(encodeURIComponent).join("/")}`;
  }

  private async check(res: Response, what: string): Promise<void> {
    if (res.ok) return;
    const body = (await res.text()).slice(0, 300);
    const code = body.match(/<Code>([^<]+)<\/Code>/)?.[1];
    throw new Error(`S3 ${what} failed (${res.status}${code ? ` ${code}` : ""})`);
  }

  async put(key: string, body: Uint8Array, contentType = "application/octet-stream"): Promise<void> {
    const res = await this.aws.fetch(this.url(key), {
      method: "PUT",
      body: body as Uint8Array<ArrayBuffer>,
      headers: { "content-type": contentType },
    });
    await this.check(res, `upload of ${key}`);
  }

  // null when the object doesn't exist.
  async get(key: string): Promise<Uint8Array<ArrayBuffer> | null> {
    const res = await this.aws.fetch(this.url(key));
    if (res.status === 404) return null;
    await this.check(res, `download of ${key}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  async delete(key: string): Promise<void> {
    const res = await this.aws.fetch(this.url(key), { method: "DELETE" });
    if (res.status === 404) return;
    await this.check(res, `delete of ${key}`);
  }

  // Every key under a prefix (follows continuation tokens).
  async list(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const q = new URLSearchParams({ "list-type": "2", prefix, ...(token ? { "continuation-token": token } : {}) });
      const res = await this.aws.fetch(`${this.base()}/?${q}`);
      await this.check(res, `listing of ${prefix}`);
      const xml = await res.text();
      for (const m of xml.matchAll(/<Key>([^<]*)<\/Key>/g)) keys.push(decodeXml(m[1]));
      const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
      token = truncated ? decodeXml(xml.match(/<NextContinuationToken>([^<]*)<\/NextContinuationToken>/)?.[1] ?? "") : undefined;
    } while (token);
    return keys;
  }
}

let cached: { key: string; store: S3Store } | null = null;

// The configured store, or null when S3 isn't set up.
export function s3Store(): S3Store | null {
  const cfg = s3ConfigFromEnv();
  if (!cfg) return null;
  const key = JSON.stringify(cfg);
  if (cached?.key !== key) cached = { key, store: new S3Store(cfg) };
  return cached.store;
}
