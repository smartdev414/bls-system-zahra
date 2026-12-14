import { NextRequest, NextResponse } from "next/server"
import prisma from "@/lib/prisma"
import { getSession } from "@/lib/auth"
import { withAudit } from "@/lib/audit"
import {
  announceConversationChange, canManageGroup, conversationDetail, markRead, membershipOf, postSystemMessage,
} from "@/lib/messaging"
import { MAX_GROUP_TITLE_LENGTH, MESSAGES_PAGE_SIZE } from "@/lib/messaging-shared"

/**
 * A conversation with its newest messages. `?before=<messageId>` pages back
 * through older ones. Opening the newest page marks the conversation read
 * (the mobile app relies on that); `?peek=1` skips it.
 */
async function handleGET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 })

    const { id } = await params
    const beforeId = req.nextUrl.searchParams.get("before")
    // Mark read first so the reply already shows this member as caught up.
    // (A non-member matches no row, so this is a no-op for them.)
    if (!beforeId && !req.nextUrl.searchParams.has("peek")) await markRead(id, session.sub)

    const conversation = await conversationDetail(session, id, { beforeId, limit: MESSAGES_PAGE_SIZE })
    if (!conversation) return NextResponse.json({ message: "Conversation not found" }, { status: 404 })

    return NextResponse.json({ conversation })
  } catch (err) {
    console.error("[GET /api/messages/conversations/[id]]", err)
    return NextResponse.json({ message: "Internal server error" }, { status: 500 })
  }
}

/** Rename a group (group admins and staff). */
async function handlePATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 })

    const { id } = await params
    const me = await membershipOf(id, session.sub)
    if (!me) return NextResponse.json({ message: "Conversation not found" }, { status: 404 })
    if (!canManageGroup(me, session.role)) {
      return NextResponse.json({ message: "Only the group's admins can change it" }, { status: 403 })
    }

    const { title: raw } = await req.json().catch(() => ({})) as { title?: string }
    const title = (raw ?? "").trim()
    if (!title || title.length > MAX_GROUP_TITLE_LENGTH) {
      return NextResponse.json({ message: `Give the group a name (up to ${MAX_GROUP_TITLE_LENGTH} characters)` }, { status: 400 })
    }
    if (title === me.conversation.title) return NextResponse.json({ ok: true })

    await prisma.conversation.update({ where: { id }, data: { title } })
    await postSystemMessage(id, session, `${session.name} renamed the group to "${title}"`, title)
    const members = await prisma.conversationMember.findMany({ where: { conversationId: id }, select: { userId: true } })
    await announceConversationChange(id, members.map((m) => m.userId))

    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error("[PATCH /api/messages/conversations/[id]]", err)
    return NextResponse.json({ message: "Internal server error" }, { status: 500 })
  }
}

export const GET = withAudit(handleGET)
export const PATCH = withAudit(handlePATCH)
