-- AlterTable
ALTER TABLE "InboxItem" ADD COLUMN "assignedToId" TEXT;
ALTER TABLE "InboxItem" ADD COLUMN "resolvedAt" DATETIME;
ALTER TABLE "InboxItem" ADD COLUMN "resolvedById" TEXT;

-- CreateIndex
CREATE INDEX "InboxItem_assignedToId_resolvedAt_idx" ON "InboxItem"("assignedToId", "resolvedAt");


-- Backfill: items already replied to count as resolved.
UPDATE "InboxItem" SET "resolvedAt" = "repliedAt", "resolvedById" = "repliedById" WHERE "repliedAt" IS NOT NULL;
