// Email notifications: who gets emailed for approvals, decisions, assignments and
// final publish failures (respecting preferences, never about your own actions),
// and the outbox: delivery, retry with backoff, no double sends, off when unset.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { form, loginAs, seedWorkspace, setup } from "./helpers";

const env = setup();

let prisma: typeof import("@/lib/db/client").prisma;
before(async () => {
  ({ prisma } = await import("@/lib/db/client"));
});
after(async () => {
  const { setEmailSenderForTests } = await import("@/lib/notify/mailer");
  setEmailSenderForTests(null);
  await prisma.$disconnect();
  env.cleanup();
});

type Mail = { to: string; subject: string; text: string; from: string };

test("who gets emailed, preferences, and reliable delivery", async () => {
  const { setEmailSenderForTests } = await import("@/lib/notify/mailer");
  const { deliverDueEmails } = await import("@/lib/notify/outbox");
  const posts = await import("@/app/actions/posts");
  const inbox = await import("@/app/actions/inbox");
  const account = await import("@/app/actions/account");
  const { runDueScheduledPosts } = await import("@/lib/core/scheduler");

  const sent: Mail[] = [];
  let failNext = 0;
  setEmailSenderForTests(async (m) => {
    if (failNext > 0) {
      failNext--;
      throw new Error("421 try again later");
    }
    sent.push(m);
  });
  process.env.MAIL_FROM = "SocialTroll <noreply@example.com>";
  process.env.PUBLIC_BASE_URL = "https://social.example.com";

  const { users, ws, accounts } = await seedWorkspace(["admin", "approver", "editor", "viewer"]);
  const emailOf = async (role: string) => (await prisma.user.findUniqueOrThrow({ where: { id: users[role].id } })).email;
  const [admin, approver, editor] = [await emailOf("admin"), await emailOf("approver"), await emailOf("editor")];
  const flush = async () => {
    sent.length = 0;
    await deliverDueEmails(new Date(Date.now() + 1000));
    return [...sent];
  };

  // 1. Submitted for approval -> approvers and admins (not the requester, not viewers)
  await loginAs(users.editor.id);
  const r = await posts.createPostAction({}, form({ body: "Spring sale starts Monday", mode: "approval", accountIds: accounts[0].id }));
  assert.match(r.ok ?? "", /submitted for approval/, r.error);
  let mails = await flush();
  assert.deepEqual(mails.map((m) => m.to).sort(), [admin, approver].sort());
  assert.match(mails[0].subject, /awaiting your approval from editor/);
  assert.match(mails[0].text, /Spring sale starts Monday/);
  assert.match(mails[0].text, /https:\/\/social\.example\.com\/posts/);
  assert.equal(mails[0].from, "SocialTroll <noreply@example.com>");

  // The approver turns approval emails off -> only the admin hears about the next one
  await loginAs(users.approver.id);
  assert.equal((await account.updateNotificationPrefsAction({}, form({ emailOnAssign: "on", emailOnPostResult: "on" }))).ok, "Saved.");
  await loginAs(users.editor.id);
  await posts.createPostAction({}, form({ body: "Second post", mode: "approval", accountIds: accounts[0].id }));
  assert.deepEqual((await flush()).map((m) => m.to), [admin]);

  // 2. Decisions go to the author, with the note
  const [first, second] = await prisma.post.findMany({ where: { workspaceId: ws.id }, orderBy: { createdAt: "asc" } });
  await loginAs(users.approver.id);
  await posts.rejectPostAction({}, form({ postId: first.id, note: "Say which stores" }));
  mails = await flush();
  assert.deepEqual(mails.map((m) => m.to), [editor]);
  assert.match(mails[0].subject, /was rejected/);
  assert.match(mails[0].text, /Note from approver: Say which stores/);
  await posts.approvePostAction({}, form({ postId: second.id }));
  mails = await flush();
  assert.ok(mails.some((m) => m.to === editor && /was approved/.test(m.subject)));

  // 3. Assignment emails the assignee, but not when you assign yourself
  const item = await prisma.inboxItem.create({
    data: { socialAccountId: accounts[0].id, network: "nextdoor", kind: "comment", externalId: "c-1", threadKey: "c-1", author: "neighbor", body: "Are you open Sunday?" },
  });
  await loginAs(users.admin.id);
  await inbox.assignInboxItemAction({}, form({ id: item.id, assigneeId: users.editor.id }));
  mails = await flush();
  assert.deepEqual(mails.map((m) => m.to), [editor]);
  assert.match(mails[0].subject, /admin assigned you a Nextdoor comment/);
  assert.match(mails[0].text, /Are you open Sunday\?/);
  await loginAs(users.editor.id);
  await inbox.assignInboxItemAction({}, form({ id: item.id, assigneeId: users.editor.id }));
  assert.equal((await flush()).length, 0, "self-assignment isn't emailed");

  // 4. A scheduled post that fails for good emails its author...
  await prisma.socialAccount.update({ where: { id: accounts[0].id }, data: { status: "disconnected" } });
  const sched = await prisma.post.create({
    data: {
      workspaceId: ws.id, authorId: users.editor.id, body: "Scheduled one", status: "scheduled", scheduledAt: new Date(Date.now() - 60_000),
      targets: { create: [{ socialAccountId: accounts[0].id }] },
    },
  });
  await runDueScheduledPosts();
  assert.equal((await prisma.post.findUniqueOrThrow({ where: { id: sched.id } })).status, "failed");
  mails = await flush();
  assert.deepEqual(mails.map((m) => m.to), [editor]);
  assert.match(mails[0].subject, /failed to publish/);
  assert.match(mails[0].text, /is disconnected/);

  // ...not when the author clicks Retry themselves (they see the result on screen)...
  await loginAs(users.editor.id);
  assert.match((await posts.publishNowAction({}, form({ postId: sched.id }))).error ?? "", /failed/);
  assert.equal((await prisma.postTarget.findFirstOrThrow({ where: { postId: sched.id } })).attempts, 2, "it really retried");
  assert.equal((await flush()).length, 0);
  // ...but yes when someone else retries the author's post
  await loginAs(users.admin.id);
  await posts.publishNowAction({}, form({ postId: sched.id }));
  assert.deepEqual((await flush()).map((m) => m.to), [editor]);

  // 5. Delivery: a failed send is retried later, and concurrent workers don't double-send
  const { enqueueEmail } = await import("@/lib/notify/outbox");
  await enqueueEmail({ to: "a@test.local", subject: "retry me", text: "x" });
  failNext = 1;
  const now = new Date(Date.now() + 1000);
  assert.equal(await deliverDueEmails(now), 0);
  const row = await prisma.emailOutbox.findFirstOrThrow({ where: { subject: "retry me" } });
  assert.equal(row.attempts, 1);
  assert.match(row.lastError ?? "", /421/);
  assert.equal(row.nextAttemptAt.getTime(), now.getTime() + 60_000);
  assert.equal(await deliverDueEmails(now), 0, "not due yet");
  sent.length = 0;
  assert.equal(await deliverDueEmails(new Date(now.getTime() + 61_000)), 1);
  assert.equal((await prisma.emailOutbox.findUniqueOrThrow({ where: { id: row.id } })).sentAt !== null, true);

  for (let i = 0; i < 5; i++) await enqueueEmail({ to: `p${i}@test.local`, subject: "parallel", text: "x" });
  sent.length = 0;
  const later = new Date(Date.now() + 1000);
  await Promise.all([deliverDueEmails(later), deliverDueEmails(later), deliverDueEmails(later)]);
  assert.equal(sent.filter((m) => m.subject === "parallel").length, 5, "each email sent exactly once");

  // 6. Test email goes straight out
  const t = await account.sendTestEmailAction({}, new FormData());
  assert.match(t.ok ?? "", /Sent to/, t.error);

  // 7. Without SMTP nothing is queued
  setEmailSenderForTests(null);
  delete process.env.SMTP_HOST;
  const before = await prisma.emailOutbox.count();
  await enqueueEmail({ to: "x@test.local", subject: "nope", text: "x" });
  assert.equal(await prisma.emailOutbox.count(), before);
  assert.match((await account.sendTestEmailAction({}, new FormData())).error ?? "", /isn't set up/);
});
