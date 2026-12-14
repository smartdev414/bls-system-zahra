// Messaging types, limits and wording shared by the API routes and the
// messaging screens. Client-safe: no server imports here.

export type ChatRole = "STUDENT" | "TUTOR" | "SUPPORT" | "ADMIN"

export type ChatPerson = {
  id: string
  name: string
  avatarUrl: string | null
  role?: ChatRole
}

export type ChatMember = ChatPerson & {
  role: ChatRole
  isAdmin: boolean
  lastReadAt: string
  online: boolean
}

export type ChatMessage = {
  id: string
  conversationId: string
  senderId: string
  kind: "USER" | "SYSTEM"
  subject: string | null
  /** The written text, exactly as sent ("" when the message is a video or file only). */
  body: string
  /**
   * One line standing for the whole message — kept for the mobile app, which
   * shows only this. New screens show `subject`, `body`, `video`, `attachment`.
   */
  content: string
  video: { url: string; duration: number | null } | null
  attachment: { url: string; name: string; mime: string; size: number | null } | null
  replyTo: { id: string; senderName: string; preview: string; hasVideo: boolean } | null
  deleted: boolean
  /** Someone other than the sender has seen it (for the mobile app's tick). */
  isRead: boolean
  createdAt: string
  sender: ChatPerson
}

export type ConversationSummary = {
  id: string
  type: "DIRECT" | "GROUP"
  title: string
  /** The other person (DIRECT), or a stand-in for the group — kept for the mobile app. */
  other: ChatPerson
  memberCount: number
  lastMessage: {
    content: string
    createdAt: string
    senderId: string
    senderName: string
    hasVideo: boolean
    isRead: boolean
  } | null
  unreadCount: number
  lastMessageAt: string
}

export type ConversationDetail = {
  id: string
  type: "DIRECT" | "GROUP"
  title: string
  createdById: string | null
  members: ChatMember[]
  /** The viewer may rename the group and add or remove people. */
  canManage: boolean
  messages: ChatMessage[]
  hasMore: boolean
  // The mobile app reads the other side from `student` / `tutor`; both are
  // filled so whichever it picks is the other person (or the group).
  student: ChatPerson
  tutor: ChatPerson
}

/** What a conversation's live channel carries, besides "new-message". */
export type TypingEvent = { userId: string; name: string; state: "typing" | "recording" | "idle" }
export type ReadEvent = { userId: string; lastReadAt: string }

// ─── Limits ──────────────────────────────────────────────────────────────────

export const MAX_SUBJECT_LENGTH = 150
export const MAX_BODY_LENGTH = 5000
export const MAX_GROUP_TITLE_LENGTH = 80
export const MAX_GROUP_MEMBERS = 300
/** A sign message is filmed in the browser or picked from the phone's camera roll. */
export const MAX_VIDEO_SECONDS = 5 * 60
export const MAX_VIDEO_BYTES = 300 * 1024 * 1024
export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024
export const MESSAGES_PAGE_SIZE = 50

export const VIDEO_MESSAGE_TYPES = ["video/mp4", "video/webm", "video/quicktime"]

export const ATTACHMENT_TYPES = [
  "image/jpeg", "image/png", "image/webp", "image/gif",
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "text/plain",
]

// ─── Wording ─────────────────────────────────────────────────────────────────

export function messagesPath(role: string): string {
  switch (role) {
    case "ADMIN": return "/admin/messages"
    case "SUPPORT": return "/support/messages"
    case "TUTOR": return "/tutor/messages"
    default: return "/student/messages"
  }
}

export function roleName(role: string | undefined): string {
  switch (role) {
    case "ADMIN": return "Admin"
    case "SUPPORT": return "Support team"
    case "TUTOR": return "Tutor"
    case "STUDENT": return "Student"
    default: return ""
  }
}

/** One short line for a message: list rows, notifications, reply quotes. */
export function previewOf(m: {
  deleted?: boolean
  subject?: string | null
  body?: string
  video?: unknown
  attachment?: { name: string } | null
}): string {
  if (m.deleted) return "Message deleted"
  const text = m.body?.trim()
  if (m.subject && text) return `${m.subject} — ${text}`
  if (m.subject) return m.subject
  if (text) return text
  if (m.video) return "🎥 Sign video"
  if (m.attachment) return `📎 ${m.attachment.name}`
  return ""
}

export function formatBytes(bytes: number | null | undefined): string {
  if (!bytes) return ""
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
