/**
 * Direct and group messaging (server side).
 *
 * Who may talk to whom
 * ────────────────────
 * One rule, `contactScope`, decides who appears in someone's "new message"
 * list and who they may start a conversation or group with:
 *
 *  - Admin and support staff: any active account.
 *  - Tutors: staff, other tutors, and the students they teach (enrolled on a
 *    course they lead or teach, or who joined one of their classes).
 *  - Students: staff and their own tutors. Students do not start private
 *    conversations with other students; they talk to classmates in groups a
 *    tutor or staff member made (safeguarding — change `contactScope` here if
 *    the school decides otherwise).
 *
 * Only tutors and staff create groups. Once someone is in a conversation they
 * can always reply in it; membership (ConversationMember) is the gate for
 * reading, writing, the live channel and the files sent in it.
 */

import { randomUUID } from "crypto"
import type { Prisma } from "@/app/generated/prisma/client"
import prisma from "@/lib/prisma"
import type { SessionPayload } from "@/lib/auth"
import { isStaff } from "@/lib/permissions"
import { joinedClassOf } from "@/lib/session-access"
import { isOnline } from "@/lib/engagement"
import { publicUrl } from "@/lib/s3"
import { sanitizeUploadFileName } from "@/lib/upload-filename"
import { getPusher } from "@/lib/pusher-server"
import { inBackground, sendPushToUser } from "@/lib/push"
import {
  messagesPath, previewOf,
  type ChatMember, type ChatMessage, type ChatPerson, type ChatRole,
  type ConversationDetail, type ConversationSummary,
} from "@/lib/messaging-shared"

type Session = Pick<SessionPayload, "sub" | "role" | "name">

// ─── Who can message whom ────────────────────────────────────────────────────

export function contactScope(session: Session): Prisma.UserWhereInput {
  const me = session.sub
  const base: Prisma.UserWhereInput = { id: { not: me }, status: "ACTIVE" }

  if (isStaff(session.role)) return base

  if (session.role === "TUTOR") {
    return {
      ...base,
      OR: [
        { role: { in: ["ADMIN", "SUPPORT", "TUTOR"] } },
        {
          role: "STUDENT",
          enrollments: {
            some: { course: { OR: [{ tutorId: me }, { teachers: { some: { tutorId: me } } }] } },
          },
        },
        joinedClassOf(me),
      ],
    }
  }

  // Students
  const attended = { attendances: { some: { studentId: me, joinedAt: { not: null } } } }
  return {
    ...base,
    OR: [
      { role: { in: ["ADMIN", "SUPPORT"] } },
      {
        role: "TUTOR",
        OR: [
          { courses: { some: { enrollments: { some: { studentId: me } } } } },
          { teachingCourses: { some: { course: { enrollments: { some: { studentId: me } } } } } },
          { hostedSessions: { some: attended } },
          { coTutorSessions: { some: { session: attended } } },
        ],
      },
    ],
  }
}

export function canCreateGroups(role: string): boolean {
  return role === "TUTOR" || isStaff(role)
}

/** The subset of `userIds` the caller may start a conversation with. */
export async function allowedRecipients(session: Session, userIds: string[]): Promise<Set<string>> {
  if (userIds.length === 0) return new Set()
  const users = await prisma.user.findMany({
    where: { AND: [{ id: { in: userIds } }, contactScope(session)] },
    select: { id: true },
  })
  return new Set(users.map((u) => u.id))
}

// ─── Membership ──────────────────────────────────────────────────────────────

export async function membershipOf(conversationId: string, userId: string) {
  return prisma.conversationMember.findUnique({
    where: { conversationId_userId: { conversationId, userId } },
    include: { conversation: { select: { id: true, type: true, title: true, createdById: true } } },
  })
}

/** Group admins, and staff in any group they belong to. */
export function canManageGroup(
  member: { isAdmin: boolean; conversation: { type: string } },
  role: string,
): boolean {
  return member.conversation.type === "GROUP" && (member.isAdmin || isStaff(role))
}

export function directKeyOf(a: string, b: string): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`
}

// ─── Files ───────────────────────────────────────────────────────────────────

export const MESSAGE_MEDIA_PREFIX = "messages/"

/** Where a member's upload into a conversation goes: messages/{conv}/{user}/{uuid}/{name}. */
export function messageUploadKey(conversationId: string, userId: string, fileName: string): string {
  return `${MESSAGE_MEDIA_PREFIX}${conversationId}/${userId}/${randomUUID()}/${sanitizeUploadFileName(fileName)}`
}

/** The conversation a stored message file belongs to, from its key. */
export function conversationOfMediaKey(key: string): string | null {
  const m = key.match(/^messages\/([^/]+)\/[^/]+\/[^/]+\/[^/]+$/)
  return m ? m[1] : null
}

/**
 * True when `url` is a file this sender uploaded into this conversation. The
 * browser hands the URL back when sending, so it is re-checked rather than
 * trusted — otherwise a message could point at any file in the bucket.
 */
export function isOwnMessageUpload(url: unknown, conversationId: string, userId: string): url is string {
  if (typeof url !== "string") return false
  let key: string
  try {
    key = decodeURIComponent(new URL(url).pathname.slice(1))
  } catch {
    return false
  }
  return (
    !key.split("/").some((s) => s === "" || s === "." || s === "..") &&
    key.startsWith(`${MESSAGE_MEDIA_PREFIX}${conversationId}/${userId}/`) &&
    publicUrl(key) === url
  )
}

// ─── Shaping rows for the client ─────────────────────────────────────────────

const personSelect = { id: true, name: true, avatarUrl: true, role: true } as const

export const messageInclude = {
  sender: { select: personSelect },
  replyTo: {
    select: {
      id: true, subject: true, content: true, videoUrl: true, attachmentName: true, deletedAt: true,
      sender: { select: { name: true } },
    },
  },
} satisfies Prisma.MessageInclude

type MessageRow = Prisma.MessageGetPayload<{ include: typeof messageInclude }>

function person(u: { id: string; name: string; avatarUrl: string | null; role?: string }): ChatPerson {
  return { id: u.id, name: u.name, avatarUrl: u.avatarUrl, ...(u.role ? { role: u.role as ChatRole } : {}) }
}

/**
 * `readers` are the other members' "read up to" times; a message counts as
 * read once any of them has passed it (exact for a direct conversation).
 */
export function serializeMessage(m: MessageRow, readers: Date[] = []): ChatMessage {
  const deleted = !!m.deletedAt
  const video = !deleted && m.videoUrl ? { url: m.videoUrl, duration: m.videoDuration } : null
  const attachment = !deleted && m.attachmentUrl
    ? { url: m.attachmentUrl, name: m.attachmentName ?? "File", mime: m.attachmentMime ?? "", size: m.attachmentSize }
    : null
  const subject = deleted ? null : m.subject
  const body = deleted ? "" : m.content
  const r = m.replyTo
  return {
    id: m.id,
    conversationId: m.conversationId,
    senderId: m.senderId,
    kind: m.kind,
    subject,
    body,
    content: previewOf({ deleted, subject, body, video, attachment }),
    video,
    attachment,
    replyTo: r
      ? {
          id: r.id,
          senderName: r.sender.name,
          hasVideo: !r.deletedAt && !!r.videoUrl,
          preview: previewOf({
            deleted: !!r.deletedAt,
            subject: r.subject,
            body: r.content,
            video: r.videoUrl,
            attachment: r.attachmentName ? { name: r.attachmentName } : null,
          }),
        }
      : null,
    deleted,
    isRead: readers.some((t) => t >= m.createdAt),
    createdAt: m.createdAt.toISOString(),
    sender: person(m.sender),
  }
}

/** Unread messages per conversation for one user (others' messages after their read mark). */
export async function unreadCounts(userId: string, conversationIds?: string[]): Promise<Map<string, number>> {
  const rows = conversationIds
    ? await prisma.$queryRaw<{ conversationId: string; n: number }[]>`
        SELECT m."conversationId", COUNT(*)::int AS n
        FROM "Message" m
        JOIN "ConversationMember" cm ON cm."conversationId" = m."conversationId" AND cm."userId" = ${userId}
        WHERE m."senderId" <> ${userId} AND m."kind" = 'USER' AND m."deletedAt" IS NULL
          AND m."createdAt" > cm."lastReadAt"
          AND m."conversationId" = ANY(${conversationIds})
        GROUP BY m."conversationId"`
    : await prisma.$queryRaw<{ conversationId: string; n: number }[]>`
        SELECT m."conversationId", COUNT(*)::int AS n
        FROM "Message" m
        JOIN "ConversationMember" cm ON cm."conversationId" = m."conversationId" AND cm."userId" = ${userId}
        WHERE m."senderId" <> ${userId} AND m."kind" = 'USER' AND m."deletedAt" IS NULL
          AND m."createdAt" > cm."lastReadAt"
        GROUP BY m."conversationId"`
  return new Map(rows.map((r) => [r.conversationId, r.n]))
}

function groupStandIn(c: { id: string; title: string | null }): ChatPerson {
  return { id: c.id, name: c.title || "Group", avatarUrl: null }
}

export async function conversationSummaries(userId: string): Promise<ConversationSummary[]> {
  const conversations = await prisma.conversation.findMany({
    where: { members: { some: { userId } } },
    orderBy: { lastMessageAt: "desc" },
    include: {
      members: { select: { userId: true, lastReadAt: true, user: { select: personSelect } } },
      messages: {
        orderBy: { createdAt: "desc" },
        take: 1,
        include: messageInclude,
      },
    },
  })
  const unread = await unreadCounts(userId, conversations.map((c) => c.id))

  return conversations.map((c) => {
    const others = c.members.filter((m) => m.userId !== userId)
    const other = c.type === "DIRECT"
      ? person(others[0]?.user ?? { id: "", name: "Former member", avatarUrl: null })
      : groupStandIn(c)
    const last = c.messages[0]
      ? serializeMessage(c.messages[0], others.map((o) => o.lastReadAt))
      : null
    return {
      id: c.id,
      type: c.type,
      title: c.type === "GROUP" ? (c.title || "Group") : other.name,
      other,
      memberCount: c.members.length,
      lastMessage: last
        ? {
            content: last.content,
            createdAt: last.createdAt,
            senderId: last.senderId,
            senderName: last.sender.name,
            hasVideo: !!last.video,
            isRead: last.isRead,
          }
        : null,
      unreadCount: unread.get(c.id) ?? 0,
      lastMessageAt: c.lastMessageAt.toISOString(),
    }
  })
}

/**
 * One conversation as its member sees it: members, the newest page of
 * messages (or the page before `beforeId`), and whether they may manage it.
 */
export async function conversationDetail(
  session: Session,
  conversationId: string,
  { beforeId, limit }: { beforeId?: string | null; limit: number },
): Promise<ConversationDetail | null> {
  const me = await membershipOf(conversationId, session.sub)
  if (!me) return null

  const before = beforeId
    ? await prisma.message.findFirst({ where: { id: beforeId, conversationId }, select: { createdAt: true } })
    : null

  const [members, page] = await Promise.all([
    prisma.conversationMember.findMany({
      where: { conversationId },
      orderBy: { joinedAt: "asc" },
      include: { user: { select: { ...personSelect, lastActiveAt: true } } },
    }),
    prisma.message.findMany({
      where: { conversationId, ...(before ? { createdAt: { lt: before.createdAt } } : {}) },
      orderBy: { createdAt: "desc" },
      take: limit + 1,
      include: messageInclude,
    }),
  ])

  const hasMore = page.length > limit
  const rows = page.slice(0, limit).reverse()
  const readersOf = (senderId: string) =>
    members.filter((m) => m.userId !== senderId).map((m) => m.lastReadAt)

  const chatMembers: ChatMember[] = members.map((m) => ({
    id: m.user.id,
    name: m.user.name,
    avatarUrl: m.user.avatarUrl,
    role: m.user.role as ChatRole,
    isAdmin: m.isAdmin,
    lastReadAt: m.lastReadAt.toISOString(),
    online: isOnline(m.user.lastActiveAt),
  }))

  const myself = person(chatMembers.find((m) => m.id === session.sub) ?? { id: session.sub, name: session.name, avatarUrl: null })
  const conv = me.conversation
  const otherSide = conv.type === "DIRECT"
    ? person(chatMembers.find((m) => m.id !== session.sub) ?? { id: "", name: "Former member", avatarUrl: null })
    : groupStandIn(conv)

  return {
    id: conv.id,
    type: conv.type,
    title: conv.type === "GROUP" ? (conv.title || "Group") : otherSide.name,
    createdById: conv.createdById,
    members: chatMembers,
    canManage: canManageGroup(me, session.role),
    messages: rows.map((m) => serializeMessage(m, readersOf(m.senderId))),
    hasMore,
    student: session.role === "STUDENT" ? myself : otherSide,
    tutor: session.role === "STUDENT" ? otherSide : myself,
  }
}

/** Marks everything in the conversation as read for this member and tells the others. */
export async function markRead(conversationId: string, userId: string): Promise<void> {
  const now = new Date()
  const { count } = await prisma.conversationMember.updateMany({
    where: { conversationId, userId, lastReadAt: { lt: now } },
    data: { lastReadAt: now },
  })
  if (count === 0) return
  await safeTrigger(`private-conversation-${conversationId}`, "read", { userId, lastReadAt: now.toISOString() })
  // Other tabs and the header badge of this same person.
  await safeTrigger(`private-user-${userId}`, "messages-read", { conversationId })
}

// ─── Live events and alerts ──────────────────────────────────────────────────

/** Pusher can be absent (local dev) or briefly down; a send must never fail because of it. */
export async function safeTrigger(channels: string | string[], event: string, payload: unknown): Promise<void> {
  const list = Array.isArray(channels) ? channels : [channels]
  try {
    // Pusher takes at most 100 channels per call.
    for (let i = 0; i < list.length; i += 100) {
      await getPusher().trigger(list.slice(i, i + 100), event, payload)
    }
  } catch (err) {
    console.error(`[messaging] pusher ${event}`, err)
  }
}

/** Tells every member's devices that the conversation list changed (renamed, added, removed). */
export async function announceConversationChange(conversationId: string, userIds: string[]): Promise<void> {
  await Promise.all([
    safeTrigger(`private-conversation-${conversationId}`, "conversation-updated", { conversationId }),
    safeTrigger(userIds.map((id) => `private-user-${id}`), "conversation-updated", { conversationId }),
  ])
}

/**
 * Everything that follows a new message: the open thread (conversation
 * channel), every member's list and badge (their own channel), and a phone /
 * browser notification for everyone but the sender. Deaf members rely on
 * these visual alerts — there is no sound to fall back on.
 */
export async function announceMessage(message: ChatMessage, conversationTitle: string, type: "DIRECT" | "GROUP") {
  const members = await prisma.conversationMember.findMany({
    where: { conversationId: message.conversationId },
    select: { userId: true, user: { select: { role: true } } },
  })
  const others = members.filter((m) => m.userId !== message.senderId)

  await Promise.all([
    safeTrigger(`private-conversation-${message.conversationId}`, "new-message", message),
    safeTrigger(
      members.map((m) => `private-user-${m.userId}`),
      "new-message",
      {
        conversationId: message.conversationId,
        messageId: message.id,
        senderId: message.senderId,
        senderName: message.sender.name,
        title: conversationTitle,
        type,
        preview: message.content,
        hasVideo: !!message.video,
      },
    ),
  ])

  if (message.kind !== "USER") return
  const preview = message.content.length > 140 ? `${message.content.slice(0, 137)}…` : message.content
  // How many each member now has unread here, so the notification can say
  // "3 new messages" rather than only the latest.
  const unread = new Map(
    (await prisma.$queryRaw<{ userId: string; n: number }[]>`
      SELECT cm."userId", COUNT(m.id)::int AS n
      FROM "ConversationMember" cm
      JOIN "Message" m ON m."conversationId" = cm."conversationId"
        AND m."senderId" <> cm."userId" AND m."kind" = 'USER' AND m."deletedAt" IS NULL
        AND m."createdAt" > cm."lastReadAt"
      WHERE cm."conversationId" = ${message.conversationId}
      GROUP BY cm."userId"`.catch(() => [])
    ).map((r) => [r.userId, r.n]),
  )
  for (const m of others) {
    const n = unread.get(m.userId) ?? 1
    const from = type === "GROUP" ? `${message.sender.name} in ${conversationTitle}` : message.sender.name
    inBackground(() =>
      sendPushToUser(m.userId, {
        title: n > 1 ? `${from} · ${n} new messages` : type === "GROUP" ? from : `Message from ${from}`,
        body: preview || "New message",
        url: `${messagesPath(m.user.role)}?conversation=${message.conversationId}`,
        tag: `conversation-${message.conversationId}`,
      }),
    )
  }
}

/** A "Sam added Alex" line in a group. */
export async function postSystemMessage(conversationId: string, actor: Session, text: string, title: string) {
  const [row] = await prisma.$transaction([
    prisma.message.create({
      data: { conversationId, senderId: actor.sub, kind: "SYSTEM", content: text },
      include: messageInclude,
    }),
    prisma.conversation.update({ where: { id: conversationId }, data: { lastMessageAt: new Date() } }),
  ])
  await announceMessage(serializeMessage(row), title, "GROUP")
}

export function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? ""
  if (names.length <= 3) return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
  return `${names.slice(0, 2).join(", ")} and ${names.length - 2} others`
}
