-- AlterTable
ALTER TABLE "InboxItem" ADD COLUMN "threadKey" TEXT NOT NULL DEFAULT '';

-- CreateIndex
CREATE INDEX "InboxItem_socialAccountId_threadKey_idx" ON "InboxItem"("socialAccountId", "threadKey");


-- Backfill: Bluesky DMs ("chat:<convo>:<message>") group by conversation; everything
-- else already stored becomes a thread of one (new items get proper keys on sync).
UPDATE "InboxItem"
SET "threadKey" = 'chat:' || substr("externalId", 6, instr(substr("externalId", 6), ':') - 1)
WHERE "externalId" LIKE 'chat:%:%';
UPDATE "InboxItem" SET "threadKey" = "externalId" WHERE "threadKey" = '';
