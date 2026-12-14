import { NextRequest, NextResponse } from "next/server"
import prisma from "@/lib/prisma"
import { getSession } from "@/lib/auth"
import { withAudit } from "@/lib/audit"
import { announceConversationChange, canManageGroup, membershipOf, postSystemMessage } from "@/lib/messaging"

/**
 * Leave a group (your own id) or remove someone from it (group admins and
 * staff). A group is never left without an admin: the longest-standing member
 * takes over; the last one out deletes the group.
 */
async function handleDELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string; userId: string }> }
) {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 })

    const { id, userId } = await params
    const me = await membershipOf(id, session.sub)
    if (!me) return NextResponse.json({ message: "Conversation not found" }, { status: 404 })
    if (me.conversation.type !== "GROUP") {
      return NextResponse.json({ message: "You can only leave groups" }, { status: 400 })
    }

    const leaving = userId === session.sub
    if (!leaving && !canManageGroup(me, session.role)) {
      return NextResponse.json({ message: "Only the group's admins can remove people" }, { status: 403 })
    }

    const target = await prisma.conversationMember.findUnique({
      where: { conversationId_userId: { conversationId: id, userId } },
      select: { userId: true, user: { select: { name: true } } },
    })
    if (!target) return NextResponse.json({ message: "That person is not in this group" }, { status: 404 })

    const before = await prisma.conversationMember.findMany({ where: { conversationId: id }, select: { userId: true } })
    await prisma.conversationMember.delete({ where: { conversationId_userId: { conversationId: id, userId } } })

    const rest = await prisma.conversationMember.findMany({
      where: { conversationId: id },
      orderBy: { joinedAt: "asc" },
      select: { userId: true, isAdmin: true },
    })
    if (rest.length === 0) {
      await prisma.conversation.delete({ where: { id } })
      return NextResponse.json({ ok: true })
    }
    if (!rest.some((m) => m.isAdmin)) {
      await prisma.conversationMember.update({
        where: { conversationId_userId: { conversationId: id, userId: rest[0].userId } },
        data: { isAdmin: true },
      })
    }

    const title = me.conversation.title || "Group"
    await postSystemMessage(
      id, session,
      leaving ? `${session.name} left the group` : `${session.name} removed ${target.user.name}`,
      title,
    )
    // Everyone who was in it, including whoever just left, so their list updates.
    await announceConversationChange(id, before.map((m) => m.userId))

    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error("[DELETE /api/messages/conversations/[id]/members/[userId]]", err)
    return NextResponse.json({ message: "Internal server error" }, { status: 500 })
  }
}

export const DELETE = withAudit(handleDELETE)
