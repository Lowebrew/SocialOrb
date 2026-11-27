import { test } from "node:test";
import assert from "node:assert/strict";
import { assertPublicVideoUrl, isPrivateAddress, planUploadChunks } from "./video";

const MB = 1024 * 1024;

test("private, loopback, link-local and metadata addresses are blocked", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"]) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
});

test("public addresses are allowed", () => {
  for (const ip of ["8.8.8.8", "172.32.0.1", "142.250.80.46", "2607:f8b0:4005:80b::200e"]) {
    assert.equal(isPrivateAddress(ip), false, ip);
  }
});

test("video URLs must be https and public", async () => {
  await assert.rejects(assertPublicVideoUrl("http://example.com/a.mp4"), /https/);
  await assert.rejects(assertPublicVideoUrl("not a url"), /valid URL/);
  await assert.rejects(assertPublicVideoUrl("https://user:pw@example.com/a.mp4"), /credentials/);
  await assert.rejects(assertPublicVideoUrl("https://127.0.0.1/a.mp4"), /public/);
  await assert.rejects(assertPublicVideoUrl("https://[::1]/a.mp4"), /public/);
  await assert.rejects(assertPublicVideoUrl("https://169.254.169.254/latest/meta-data"), /public/);
  await assert.rejects(assertPublicVideoUrl("https://localhost/a.mp4"), /public/);
  assert.equal((await assertPublicVideoUrl("https://8.8.8.8/a.mp4")).hostname, "8.8.8.8");
});

test("small videos upload as a single chunk", () => {
  assert.deepEqual(planUploadChunks(3 * MB), { chunkSize: 3 * MB, totalChunkCount: 1 });
  assert.deepEqual(planUploadChunks(64 * MB), { chunkSize: 64 * MB, totalChunkCount: 1 });
});

test("large videos split into chunks with the remainder in the last one", () => {
  const size = 100 * MB + 123;
  const { chunkSize, totalChunkCount } = planUploadChunks(size);
  assert.equal(chunkSize, 32 * MB);
  assert.equal(totalChunkCount, 3);
  const last = size - (totalChunkCount - 1) * chunkSize;
  assert.ok(last >= chunkSize && last < 2 * chunkSize, "final chunk stays under 2x chunk size (TikTok max 128 MB)");
});
