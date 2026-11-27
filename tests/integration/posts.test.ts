// Post server actions end to end: drafts, scheduling, editing, approvals,
// rescheduling, deletion, workspace isolation, and editing with images.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { form, inHours, loginAs, seedWorkspace, setup } from "./helpers";

const env = setup();

let prisma: typeof import("@/lib/db/client").prisma;
let actions: typeof import("@/app/actions/posts");
before(async () => {
  ({ prisma } = await import("@/lib/db/client"));
  actions = await import("@/app/actions/posts");
});
after(async () => {
  await prisma.$disconnect();
  env.cleanup();
});

test("drafts, scheduling and validation", async () => {
  const { ws, users, accounts } = await seedWorkspace(["editor"]);
  await loginAs(users.editor.id);

  assert.deepEqual(await actions.createPostAction({}, form({ body: "idea", mode: "draft" })), { ok: "Draft saved." });
  const draft = await prisma.post.findFirstOrThrow({ where: { workspaceId: ws.id } });
  assert.equal(draft.status, "draft");

  const bare = await actions.createPostAction({}, form({ body: "x", mode: "schedule", accountIds: accounts[0].id, scheduledAt: "2030-01-01T09:00" }));
  assert.equal(bare.error, "Invalid schedule date.", "wall-clock time without an offset is ambiguous");
  const past = await actions.createPostAction({}, form({ body: "x", mode: "schedule", accountIds: accounts[0].id, scheduledAt: inHours(-1) }));
  assert.equal(past.error, "Pick a time in the future.");

  const r = await actions.updatePostAction({}, form({ postId: draft.id, body: "idea v2", mode: "schedule", accountIds: accounts[0].id, scheduledAt: inHours(2) }));
  assert.match(r.ok ?? "", /^Scheduled for/);
  const edited = await prisma.post.findUniqueOrThrow({ where: { id: draft.id }, include: { targets: true } });
  assert.equal(edited.status, "scheduled");
  assert.equal(edited.targets.length, 1);

  await actions.unschedulePostAction({}, form({ postId: draft.id }));
  assert.equal((await prisma.post.findUniqueOrThrow({ where: { id: draft.id } })).status, "draft");
  assert.match((await actions.reschedulePostAction(draft.id, inHours(3))).error ?? "", /Only scheduled or pending/);
});

test("approval flow, notes, supersession and the approved-content guard", async () => {
  const { users, accounts } = await seedWorkspace(["editor", "approver"]);
  await loginAs(users.editor.id);
  await actions.createPostAction({}, form({ body: "review me", mode: "approval", accountIds: accounts[0].id, scheduledAt: inHours(2) }));
  const post = await prisma.post.findFirstOrThrow({ where: { body: "review me" } });

  // Drag on the calendar
  const moved = inHours(26);
  assert.equal((await actions.reschedulePostAction(post.id, moved)).error, undefined);
  assert.equal((await prisma.post.findUniqueOrThrow({ where: { id: post.id } })).scheduledAt!.toISOString(), moved);

  // Editing a pending post supersedes the open request
  await actions.updatePostAction({}, form({ postId: post.id, body: "review me v2", mode: "approval", accountIds: accounts[0].id, scheduledAt: inHours(2) }));
  const statuses = (await prisma.approval.findMany({ where: { postId: post.id }, orderBy: { createdAt: "asc" } })).map((a) => a.status);
  assert.deepEqual(statuses, ["superseded", "pending"]);

  // Only approvers decide; rejection reasons are stored
  assert.match((await actions.rejectPostAction({}, form({ postId: post.id }))).error ?? "", /Only approvers/);
  await loginAs(users.approver.id);
  await actions.rejectPostAction({}, form({ postId: post.id, note: "Fix the typo" }));
  const rejected = await prisma.approval.findFirstOrThrow({ where: { postId: post.id, status: "rejected" } });
  assert.equal(rejected.note, "Fix the typo");

  await loginAs(users.editor.id);
  await actions.updatePostAction({}, form({ postId: post.id, body: "fixed", mode: "approval", accountIds: accounts[0].id, scheduledAt: inHours(2) }));
  await loginAs(users.approver.id);
  await actions.approvePostAction({}, form({ postId: post.id }));
  assert.equal((await prisma.post.findUniqueOrThrow({ where: { id: post.id } })).status, "scheduled");

  // Editor can't change approved content and send it out; an approver can
  await loginAs(users.editor.id);
  const sneaky = await actions.updatePostAction({}, form({ postId: post.id, body: "sneaky", mode: "schedule", accountIds: accounts[0].id, scheduledAt: inHours(2) }));
  assert.match(sneaky.error ?? "", /need re-approval/);
  assert.equal((await prisma.post.findUniqueOrThrow({ where: { id: post.id } })).body, "fixed");
  await loginAs(users.approver.id);
  const ok = await actions.updatePostAction({}, form({ postId: post.id, body: "tweak", mode: "schedule", accountIds: accounts[0].id, scheduledAt: inHours(2) }));
  assert.equal(ok.error, undefined);
});

test("publishing lock, deletion rules and workspace isolation", async () => {
  const { users, accounts } = await seedWorkspace(["editor", "approver"]);
  const outsider = (await seedWorkspace(["admin"])).users.admin;
  await loginAs(users.editor.id);
  await actions.createPostAction({}, form({ body: "later", mode: "schedule", accountIds: accounts[0].id, scheduledAt: inHours(2) }));
  const post = await prisma.post.findFirstOrThrow({ where: { body: "later" } });

  await prisma.post.update({ where: { id: post.id }, data: { status: "publishing" } });
  assert.match((await actions.updatePostAction({}, form({ postId: post.id, body: "late", mode: "draft" }))).error ?? "", /can be edited/);
  assert.match((await actions.deletePostAction({}, form({ postId: post.id }))).error ?? "", /publishing right now/);
  await prisma.post.update({ where: { id: post.id }, data: { status: "scheduled" } });

  await loginAs(outsider.id);
  for (const res of [
    await actions.updatePostAction({}, form({ postId: post.id, body: "x", mode: "draft" })),
    await actions.deletePostAction({}, form({ postId: post.id })),
    await actions.unschedulePostAction({}, form({ postId: post.id })),
    await actions.reschedulePostAction(post.id, inHours(5)),
    await actions.publishNowAction({}, form({ postId: post.id })),
  ]) assert.ok(res.error, "another workspace's admin is blocked");

  await loginAs(users.editor.id);
  await actions.createPostAction({}, form({ body: "goes live", mode: "publish", accountIds: accounts[0].id }));
  const live = await prisma.post.findFirstOrThrow({ where: { body: "goes live" } });
  assert.equal(live.status, "published");
  assert.match((await actions.deletePostAction({}, form({ postId: live.id }))).error ?? "", /Only approvers/);
  await loginAs(users.approver.id);
  assert.match((await actions.deletePostAction({}, form({ postId: live.id }))).ok ?? "", /stays live/);
  assert.equal(await prisma.post.count({ where: { id: live.id } }), 0);
});

test("editing keeps, re-labels, removes and adds images", async () => {
  const sharp = (await import("sharp")).default;
  const { uploadDir } = await import("@/lib/media/store");
  const { users } = await seedWorkspace(["editor"]);
  await loginAs(users.editor.id);
  const png = async (c: string) =>
    new File([new Uint8Array(await sharp({ create: { width: 64, height: 64, channels: 3, background: c } }).png().toBuffer())], `${c}.png`, { type: "image/png" });
  const file = (id: string) => path.join(uploadDir(), `${id}.jpg`);

  const f = form({ body: "with pics", mode: "draft" });
  f.append("images", await png("red")); f.append("imageAlt", "red square");
  f.append("images", await png("blue")); f.append("imageAlt", "blue square");
  await actions.createPostAction({}, f);
  const post = await prisma.post.findFirstOrThrow({ where: { body: "with pics" } });
  const [red, blue] = JSON.parse(post.mediaJson) as { assetId: string }[];
  assert.ok(existsSync(file(red.assetId)) && existsSync(file(blue.assetId)));

  const e = form({ postId: post.id, body: "with pics v2", mode: "draft", keepMedia: red.assetId, [`alt_${red.assetId}`]: "a red square" });
  e.append("images", await png("green")); e.append("imageAlt", "green square");
  assert.equal((await actions.updatePostAction({}, e)).error, undefined);
  const media = JSON.parse((await prisma.post.findUniqueOrThrow({ where: { id: post.id } })).mediaJson) as { assetId: string; alt?: string }[];
  assert.deepEqual(media.map((m) => m.alt), ["a red square", "green square"]);
  assert.equal(existsSync(file(blue.assetId)), false, "removed image deleted from disk");

  await actions.deletePostAction({}, form({ postId: post.id }));
  assert.ok(media.every((m) => !existsSync(file(m.assetId))), "deleting the post removes its images");
});
