import { NextRequest, NextResponse } from "next/server"
import prisma from "@/lib/prisma"
import { getSession } from "@/lib/auth"
import { withAudit } from "@/lib/audit"
import {
  announceMessage, isOwnMessageUpload, markRead, membershipOf, messageInclude, serializeMessage,
} from "@/lib/messaging"
import {
  ATTACHMENT_TYPES, MAX_ATTACHMENT_BYTES, MAX_BODY_LENGTH, MAX_SUBJECT_LENGTH, MAX_VIDEO_SECONDS,
} from "@/lib/messaging-shared"
import { fixMessageVideosSoon } from "@/lib/answer-video-format"

type Body = {
  content?: string
  subject?: string
  videoUrl?: string
  videoDuration?: number
  attachment?: { url?: string; name?: string; mime?: string; size?: number }
  replyToId?: string
}

/**
 * Send a message. Any mix of a subject line, text, a sign video and one file;
 * at least one of text, video or file. Files are uploaded first through
 * ../upload and their URLs passed here. `{ content }` alone still works (the
 * mobile app sends that).
 */
async function handlePOST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 })

    const { id: conversationId } = await params
    const me = await membershipOf(conversationId, session.sub)
    if (!me) return NextResponse.json({ message: "Conversation not found" }, { status: 404 })

    const body = await req.json().catch(() => ({})) as Body
    const text = typeof body.content === "string" ? body.content.trim() : ""
    const subject = typeof body.subject === "string" ? body.subject.trim() : ""

    if (text.length > MAX_BODY_LENGTH) {
      return NextResponse.json({ message: `Messages can be up to ${MAX_BODY_LENGTH} characters` }, { status: 400 })
    }
    if (subject.length > MAX_SUBJECT_LENGTH) {
      return NextResponse.json({ message: `The subject can be up to ${MAX_SUBJECT_LENGTH} characters` }, { status: 400 })
    }

    let videoUrl: string | null = null
    if (body.videoUrl != null) {
      if (!isOwnMessageUpload(body.videoUrl, conversationId, session.sub)) {
        return NextResponse.json({ message: "That video could not be found — please record it again" }, { status: 400 })
      }
      videoUrl = body.videoUrl
    }
    const videoDuration = videoUrl && Number.isFinite(body.videoDuration)
      ? Math.max(0, Math.min(MAX_VIDEO_SECONDS * 2, Math.round(body.videoDuration!)))
      : null

    let attachment: { url: string; name: string; mime: string; size: number | null } | null = null
    if (body.attachment) {
      const a = body.attachment
      if (!isOwnMessageUpload(a.url, conversationId, session.sub) || !a.mime || !ATTACHMENT_TYPES.includes(a.mime)) {
        return NextResponse.json({ message: "That file could not be attached — please try again" }, { status: 400 })
      }
      const size = Number.isFinite(a.size) ? Math.round(a.size!) : null
      if (size && size > MAX_ATTACHMENT_BYTES) {
        return NextResponse.json({ message: "That file is too large" }, { status: 400 })
      }
      attachment = { url: a.url, name: String(a.name || "File").slice(0, 200), mime: a.mime, size }
    }

    if (!text && !videoUrl && !attachment) {
      return NextResponse.json({ message: "Write a message, record a sign video or attach a file" }, { status: 400 })
    }

    let replyToId: string | null = null
    if (body.replyToId) {
      const parent = await prisma.message.findFirst({
        where: { id: body.replyToId, conversationId, kind: "USER" },
        select: { id: true },
      })
      replyToId = parent?.id ?? null
    }

    const [row] = await prisma.$transaction([
      prisma.message.create({
        data: {
          conversationId,
          senderId: session.sub,
          subject: subject || null,
          content: text,
          videoUrl,
          videoDuration,
          attachmentUrl: attachment?.url,
          attachmentName: attachment?.name,
          attachmentMime: attachment?.mime,
          attachmentSize: attachment?.size,
          replyToId,
        },
        include: messageInclude,
      }),
      prisma.conversation.update({
        where: { id: conversationId },
        data: { lastMessageAt: new Date() },
      }),
    ])

    const message = serializeMessage(row)
    // Sending means the sender has seen everything before it.
    await markRead(conversationId, session.sub)
    await announceMessage(message, me.conversation.title || session.name, me.conversation.type)
    // Browsers record fragmented MP4 or WebM; make it a plain MP4 every phone plays.
    if (videoUrl) fixMessageVideosSoon()

    return NextResponse.json({ message }, { status: 201 })
  } catch (err) {
    console.error("[POST /api/messages/conversations/[id]/messages]", err)
    return NextResponse.json({ message: "Internal server error" }, { status: 500 })
  }
}

export const POST = withAudit(handlePOST)
