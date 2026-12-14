import { NextRequest, NextResponse } from "next/server"
import { getSession } from "@/lib/auth"
import { withAudit } from "@/lib/audit"
import { getPresignedUploadUrl, publicUrl } from "@/lib/s3"
import { membershipOf, messageUploadKey } from "@/lib/messaging"
import {
  ATTACHMENT_TYPES, MAX_ATTACHMENT_BYTES, MAX_VIDEO_BYTES, VIDEO_MESSAGE_TYPES, formatBytes,
} from "@/lib/messaging-shared"

/**
 * A presigned PUT for a sign video or a file to send in this conversation.
 * Everything lands under messages/{conversation}/{sender}/, which is private:
 * only the conversation's members get it, through /api/media.
 */
async function handlePOST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 })

    const { id } = await params
    if (!(await membershipOf(id, session.sub))) {
      return NextResponse.json({ message: "Conversation not found" }, { status: 404 })
    }

    const { kind, fileName, contentType: raw, fileSize } = await req.json().catch(() => ({})) as {
      kind?: "video" | "attachment"
      fileName?: string
      contentType?: string
      fileSize?: number
    }
    // "video/mp4;codecs=avc1" → "video/mp4"
    const contentType = (raw ?? "").split(";")[0].trim().toLowerCase()
    const isVideo = kind === "video"
    const allowed = isVideo ? VIDEO_MESSAGE_TYPES : ATTACHMENT_TYPES
    if (!allowed.includes(contentType)) {
      return NextResponse.json({
        message: isVideo
          ? "That video format isn't supported. Use MP4, WebM or MOV."
          : "That file type isn't supported. Use images, PDF, Word, PowerPoint, Excel or text files.",
      }, { status: 400 })
    }
    const max = isVideo ? MAX_VIDEO_BYTES : MAX_ATTACHMENT_BYTES
    if (!fileSize || fileSize > max) {
      return NextResponse.json({ message: `Too large — the limit is ${formatBytes(max)}` }, { status: 400 })
    }

    const ext = contentType === "video/webm" ? "webm" : contentType === "video/quicktime" ? "mov" : "mp4"
    const name = isVideo ? `sign-video-${Date.now()}.${ext}` : (fileName || "file")
    const key = messageUploadKey(id, session.sub, name)
    const presignedUrl = await getPresignedUploadUrl(key, contentType, 15 * 60)

    return NextResponse.json({ presignedUrl, fileUrl: publicUrl(key), contentType })
  } catch (err) {
    console.error("[POST /api/messages/conversations/[id]/upload]", err)
    return NextResponse.json({ message: "Internal server error" }, { status: 500 })
  }
}

export const POST = withAudit(handlePOST)
