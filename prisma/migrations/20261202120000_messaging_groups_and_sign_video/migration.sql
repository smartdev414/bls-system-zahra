-- Messaging grows from "one student, one tutor" into direct and group
-- conversations between anyone allowed to talk (lib/messaging.ts), and a
-- message can now carry a subject line, a sign-language video and a file.
--
-- Existing conversations become DIRECT ones with their student and tutor as
-- members. Read state moves from a flag on each message to a "read up to"
-- time on each member; it is carried over so nothing reads as new again.

CREATE TYPE "ConversationType" AS ENUM ('DIRECT', 'GROUP');
CREATE TYPE "MessageKind" AS ENUM ('USER', 'SYSTEM');

-- Conversation ────────────────────────────────────────────────────────────────
ALTER TABLE "Conversation"
  ADD COLUMN "type" "ConversationType" NOT NULL DEFAULT 'DIRECT',
  ADD COLUMN "title" TEXT,
  ADD COLUMN "directKey" TEXT,
  ADD COLUMN "createdById" TEXT,
  ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

UPDATE "Conversation"
SET "directKey" = LEAST("studentId", "tutorId") || ':' || GREATEST("studentId", "tutorId");

-- Members ─────────────────────────────────────────────────────────────────────
CREATE TABLE "ConversationMember" (
  "conversationId" TEXT NOT NULL,
  "userId"         TEXT NOT NULL,
  "isAdmin"        BOOLEAN NOT NULL DEFAULT false,
  "joinedAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastReadAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ConversationMember_pkey" PRIMARY KEY ("conversationId", "userId")
);

-- Each side has read everything up to just before the oldest message sent to
-- them that is still unread (or everything, when nothing is).
INSERT INTO "ConversationMember" ("conversationId", "userId", "joinedAt", "lastReadAt")
SELECT c."id", side."userId", c."createdAt",
       COALESCE(
         (SELECT MIN(m."createdAt") - INTERVAL '1 millisecond'
            FROM "Message" m
           WHERE m."conversationId" = c."id"
             AND m."senderId" <> side."userId"
             AND m."isRead" = false),
         CURRENT_TIMESTAMP
       )
FROM "Conversation" c
CROSS JOIN LATERAL (VALUES (c."studentId"), (c."tutorId")) AS side("userId");

-- The old pair columns (their indexes and foreign keys go with them).
ALTER TABLE "Conversation" DROP COLUMN "studentId", DROP COLUMN "tutorId";

CREATE UNIQUE INDEX "Conversation_directKey_key" ON "Conversation"("directKey");
CREATE INDEX "Conversation_lastMessageAt_idx" ON "Conversation"("lastMessageAt");
CREATE INDEX "ConversationMember_userId_idx" ON "ConversationMember"("userId");

ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_createdById_fkey"
  FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ConversationMember" ADD CONSTRAINT "ConversationMember_conversationId_fkey"
  FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ConversationMember" ADD CONSTRAINT "ConversationMember_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Message ─────────────────────────────────────────────────────────────────────
ALTER TABLE "Message"
  ADD COLUMN "kind" "MessageKind" NOT NULL DEFAULT 'USER',
  ADD COLUMN "subject" TEXT,
  ADD COLUMN "videoUrl" TEXT,
  ADD COLUMN "videoDuration" INTEGER,
  ADD COLUMN "attachmentUrl" TEXT,
  ADD COLUMN "attachmentName" TEXT,
  ADD COLUMN "attachmentMime" TEXT,
  ADD COLUMN "attachmentSize" INTEGER,
  ADD COLUMN "replyToId" TEXT,
  ADD COLUMN "deletedAt" TIMESTAMP(3),
  ALTER COLUMN "content" SET DEFAULT '',
  DROP COLUMN "isRead";

DROP INDEX "Message_conversationId_idx";
CREATE INDEX "Message_conversationId_createdAt_idx" ON "Message"("conversationId", "createdAt");

ALTER TABLE "Message" ADD CONSTRAINT "Message_replyToId_fkey"
  FOREIGN KEY ("replyToId") REFERENCES "Message"("id") ON DELETE SET NULL ON UPDATE CASCADE;
