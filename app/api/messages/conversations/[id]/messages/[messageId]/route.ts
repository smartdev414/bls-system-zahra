import { NextRequest, NextResponse } from "next/server"
import prisma from "@/lib/prisma"
import { getSession } from "@/lib/auth"
import { withAudit } from "@/lib/audit"
import { inBackground } from "@/lib/push"
import { deleteObject } from "@/lib/s3"
import { keyOfUrl } from "@/lib/test-recordings"
import { safeTrigger } from "@/lib/messaging"

/**
 * The sender takes a message back. Its text and files are removed for
 * everyone; the conversation shows "Message deleted" where it was.
 */
async function handleDELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string; messageId: string }> }
) {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 })

    const { id: conversationId, messageId } = await params
    const message = await prisma.message.findFirst({
      where: { id: messageId, conversationId, kind: "USER", deletedAt: null },
      select: { id: true, senderId: true, videoUrl: true, attachmentUrl: true },
    })
    if (!message) return NextResponse.json({ message: "Message not found" }, { status: 404 })
    if (message.senderId !== session.sub) {
      return NextResponse.json({ message: "You can only delete your own messages" }, { status: 403 })
    }

    await prisma.message.update({
      where: { id: messageId },
      data: {
        deletedAt: new Date(),
        subject: null,
        content: "",
        videoUrl: null,
        videoDuration: null,
        attachmentUrl: null,
        attachmentName: null,
        attachmentMime: null,
        attachmentSize: null,
      },
    })

    for (const url of [message.videoUrl, message.attachmentUrl]) {
      const key = url ? keyOfUrl(url) : null
      if (key?.startsWith(`messages/${conversationId}/`)) inBackground(() => deleteObject(key))
    }

    await safeTrigger(`private-conversation-${conversationId}`, "message-deleted", { id: messageId })
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error("[DELETE /api/messages/conversations/[id]/messages/[messageId]]", err)
    return NextResponse.json({ message: "Internal server error" }, { status: 500 })
  }
}

export const DELETE = withAudit(handleDELETE)
