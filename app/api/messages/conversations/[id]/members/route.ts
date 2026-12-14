import { NextRequest, NextResponse } from "next/server"
import prisma from "@/lib/prisma"
import { getSession } from "@/lib/auth"
import { withAudit } from "@/lib/audit"
import {
  allowedRecipients, announceConversationChange, canManageGroup, listNames, membershipOf, postSystemMessage,
} from "@/lib/messaging"
import { MAX_GROUP_MEMBERS } from "@/lib/messaging-shared"

/** Add people to a group (group admins and staff; only people they may message). */
async function handlePOST(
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
      return NextResponse.json({ message: "Only the group's admins can add people" }, { status: 403 })
    }

    const { userIds } = await req.json().catch(() => ({})) as { userIds?: string[] }
    const current = await prisma.conversationMember.findMany({ where: { conversationId: id }, select: { userId: true } })
    const already = new Set(current.map((m) => m.userId))
    const requested = [...new Set((userIds ?? []).filter((u) => typeof u === "string" && !already.has(u)))]
    if (requested.length === 0) return NextResponse.json({ added: 0 })
    if (current.length + requested.length > MAX_GROUP_MEMBERS) {
      return NextResponse.json({ message: `A group can have up to ${MAX_GROUP_MEMBERS} people` }, { status: 400 })
    }

    const allowed = await allowedRecipients(session, requested)
    if (allowed.size !== requested.length) {
      return NextResponse.json({ message: "You can only add people you are able to message" }, { status: 403 })
    }

    // They start "caught up": the group's history is there to scroll, not 200 unread.
    await prisma.conversationMember.createMany({
      data: requested.map((userId) => ({ conversationId: id, userId })),
      skipDuplicates: true,
    })
    const names = await prisma.user.findMany({ where: { id: { in: requested } }, select: { name: true } })
    const title = me.conversation.title || "Group"
    await postSystemMessage(id, session, `${session.name} added ${listNames(names.map((n) => n.name))}`, title)
    await announceConversationChange(id, [...already, ...requested])

    return NextResponse.json({ added: requested.length })
  } catch (err) {
    console.error("[POST /api/messages/conversations/[id]/members]", err)
    return NextResponse.json({ message: "Internal server error" }, { status: 500 })
  }
}

export const POST = withAudit(handlePOST)
