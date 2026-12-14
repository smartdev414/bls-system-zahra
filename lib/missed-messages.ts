/**
 * Emails about messages nobody has read. Run by the reminders cron (every 10
 * minutes, lib/reminders.ts).
 *
 * A message counts as missed once it has sat unread for MISSED_AFTER: past the
 * member's "read up to" mark and not opened in that time. The live alerts
 * (toast, title flash, phone push) cover someone who is around; this email is
 * for someone who isn't.
 *
 *  - One email per person, covering all their unread conversations.
 *  - At most one every EMAIL_EVERY per person, however busy a group gets.
 *  - Each message is emailed about once. Messages not covered yet go in
 *    the next email.
 *  - Nobody is emailed while they are online (they have seen the alerts),
 *    nor once they have read the conversation.
 *  - Only messages from the last LOOK_BACK, so the first run doesn't
 *    email everyone about old chats.
 *
 * Bookkeeping is in `ReminderSent`, like the other reminders, so this needs
 * no schema change: `missed-msg:{messageId}:{userId}` for each message
 * emailed about, and `missed-mail:{userId}:{slot}` for each email sent.
 */
import prisma from "@/lib/prisma"
import { sendEmail } from "@/lib/email"
import { missedMessagesEmail, type MissedConversation } from "@/lib/email-templates"
import { messagesPath, previewOf } from "@/lib/messaging-shared"
import { ONLINE_WITHIN_MS } from "@/lib/engagement"

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE

/** Unread this long counts as missed. */
export const MISSED_AFTER = 15 * MINUTE
/** At most one missed-messages email per person in this time. */
export const EMAIL_EVERY = HOUR
/** Older unread messages are never emailed about. */
const LOOK_BACK = 24 * HOUR
/** Keeps one run inside the cron's time limit; the rest wait for the next run. */
const MAX_EMAILS_PER_RUN = 150

interface Row {
  messageId: string
  conversationId: string
  createdAt: Date
  subject: string | null
  content: string
  videoUrl: string | null
  attachmentName: string | null
  senderName: string
  type: "DIRECT" | "GROUP"
  title: string | null
  userId: string
  userName: string
  userEmail: string
  userRole: string
}

const msgKey = (messageId: string, userId: string) => `missed-msg:${messageId}:${userId}`
const mailPrefix = (userId: string) => `missed-mail:${userId}:`

function shorten(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

export async function missedMessageEmails(now: Date = new Date()): Promise<number> {
  const missedBefore = new Date(now.getTime() - MISSED_AFTER)
  const since = new Date(now.getTime() - LOOK_BACK)
  const onlineSince = new Date(now.getTime() - ONLINE_WITHIN_MS)

  const rows = await prisma.$queryRaw<Row[]>`
    SELECT m.id AS "messageId", m."conversationId", m."createdAt", m.subject, m.content,
           m."videoUrl", m."attachmentName",
           s.name AS "senderName", c.type::text AS type, c.title,
           u.id AS "userId", u.name AS "userName", u.email AS "userEmail", u.role::text AS "userRole"
    FROM "Message" m
    JOIN "ConversationMember" cm ON cm."conversationId" = m."conversationId"
    JOIN "Conversation" c ON c.id = m."conversationId"
    JOIN "User" u ON u.id = cm."userId"
    JOIN "User" s ON s.id = m."senderId"
    WHERE m."kind" = 'USER' AND m."deletedAt" IS NULL
      AND m."senderId" <> cm."userId"
      AND m."createdAt" > cm."lastReadAt"
      AND m."createdAt" > ${since} AND m."createdAt" <= ${missedBefore}
      AND u.status = 'ACTIVE'
      AND (u."lastActiveAt" IS NULL OR u."lastActiveAt" < ${onlineSince})
      AND NOT EXISTS (
        SELECT 1 FROM "ReminderSent" r WHERE r.key = 'missed-msg:' || m.id || ':' || cm."userId"
      )
    ORDER BY m."createdAt" ASC`
  if (rows.length === 0) return 0

  const byUser = new Map<string, Row[]>()
  for (const r of rows) byUser.set(r.userId, [...(byUser.get(r.userId) ?? []), r])

  // Who already had one of these emails within the hour.
  const recent = await prisma.reminderSent.findMany({
    where: {
      createdAt: { gt: new Date(now.getTime() - EMAIL_EVERY) },
      OR: [...byUser.keys()].map((id) => ({ key: { startsWith: mailPrefix(id) } })),
    },
    select: { key: true },
  })
  const emailedLately = new Set(recent.map((r) => r.key.split(":")[1]))

  // Overlapping runs share a slot, so only one of them can claim it.
  const slot = Math.floor(now.getTime() / (10 * MINUTE))
  let sent = 0
  for (const [userId, mine] of byUser) {
    if (sent >= MAX_EMAILS_PER_RUN) break
    if (emailedLately.has(userId)) continue
    try {
      await prisma.reminderSent.create({ data: { key: `${mailPrefix(userId)}${slot}` } })
    } catch (err) {
      if ((err as { code?: string }).code === "P2002") continue
      throw err
    }

    const user = mine[0]
    const base = messagesPath(user.userRole)
    const conversations = new Map<string, MissedConversation & { newest: number }>()
    for (const m of mine) {
      const preview = shorten(previewOf({
        subject: m.subject,
        body: m.content,
        video: m.videoUrl,
        attachment: m.attachmentName ? { name: m.attachmentName } : null,
      })) || "New message"
      const entry = conversations.get(m.conversationId)
      // Rows come oldest first, so the last one seen is the newest.
      conversations.set(m.conversationId, {
        title: m.type === "GROUP" ? (m.title || "Group") : m.senderName,
        isGroup: m.type === "GROUP",
        count: (entry?.count ?? 0) + 1,
        latestSender: m.senderName,
        latestPreview: preview,
        hasVideo: (entry?.hasVideo ?? false) || !!m.videoUrl,
        link: `${base}?conversation=${m.conversationId}`,
        newest: m.createdAt.getTime(),
      })
    }
    const list = [...conversations.values()].sort((a, b) => b.newest - a.newest)

    try {
      const { subject, html } = missedMessagesEmail(user.userName, list, base)
      await sendEmail(user.userEmail, subject, html)
      // Only after a send: a failed email leaves the messages for the next run.
      await prisma.reminderSent.createMany({
        data: mine.map((m) => ({ key: msgKey(m.messageId, userId) })),
        skipDuplicates: true,
      })
      sent++
    } catch (err) {
      console.error(`[missed-messages] email to user ${userId} failed`, err)
    }
  }
  return sent
}
