import { NextRequest, NextResponse } from "next/server"
import prisma from "@/lib/prisma"
import { getSession } from "@/lib/auth"
import { withAudit } from "@/lib/audit"
import {
  allowedRecipients, announceConversationChange, canCreateGroups, conversationSummaries,
  directKeyOf, listNames, postSystemMessage,
} from "@/lib/messaging"
import { MAX_GROUP_MEMBERS, MAX_GROUP_TITLE_LENGTH } from "@/lib/messaging-shared"

async function handleGET() {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 })
    return NextResponse.json({ conversations: await conversationSummaries(session.sub) })
  } catch (err) {
    console.error("[GET /api/messages/conversations]", err)
    return NextResponse.json({ message: "Internal server error" }, { status: 500 })
  }
}

/**
 * Start a conversation.
 *  - `{ recipientId }` — a direct conversation (the existing one, if the pair already has one).
 *  - `{ type: "GROUP", title, memberIds }` — a new group; tutors and staff only.
 */
async function handlePOST(req: NextRequest) {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 })

    const body = await req.json().catch(() => ({})) as {
      recipientId?: string
      type?: "DIRECT" | "GROUP"
      title?: string
      memberIds?: string[]
    }

    if (body.type === "GROUP") {
      if (!canCreateGroups(session.role)) {
        return NextResponse.json({ message: "Only tutors and staff can create groups" }, { status: 403 })
      }
      const title = (body.title ?? "").trim()
      if (!title || title.length > MAX_GROUP_TITLE_LENGTH) {
        return NextResponse.json({ message: `Give the group a name (up to ${MAX_GROUP_TITLE_LENGTH} characters)` }, { status: 400 })
      }
      const requested = [...new Set((body.memberIds ?? []).filter((id) => typeof id === "string" && id !== session.sub))]
      if (requested.length === 0) {
        return NextResponse.json({ message: "Choose at least one person for the group" }, { status: 400 })
      }
      if (requested.length >= MAX_GROUP_MEMBERS) {
        return NextResponse.json({ message: `A group can have up to ${MAX_GROUP_MEMBERS} people` }, { status: 400 })
      }
      const allowed = await allowedRecipients(session, requested)
      if (allowed.size !== requested.length) {
        return NextResponse.json({ message: "You can only add people you are able to message" }, { status: 403 })
      }

      const conversation = await prisma.conversation.create({
        data: {
          type: "GROUP",
          title,
          createdById: session.sub,
          members: {
            create: [
              { userId: session.sub, isAdmin: true },
              ...requested.map((userId) => ({ userId })),
            ],
          },
        },
        select: { id: true },
      })
      const names = await prisma.user.findMany({ where: { id: { in: requested } }, select: { name: true } })
      await postSystemMessage(
        conversation.id, session,
        `${session.name} created the group "${title}" with ${listNames(names.map((n) => n.name))}`,
        title,
      )
      await announceConversationChange(conversation.id, [session.sub, ...requested])
      return NextResponse.json({ conversation }, { status: 201 })
    }

    // Direct
    const recipientId = body.recipientId
    if (!recipientId || typeof recipientId !== "string") {
      return NextResponse.json({ message: "recipientId is required" }, { status: 400 })
    }
    const directKey = directKeyOf(session.sub, recipientId)

    // An existing conversation stays open to both sides even if they would no
    // longer be each other's contacts (a course ended) — only starting one is gated.
    const existing = await prisma.conversation.findUnique({
      where: { directKey },
      select: { id: true, members: { select: { userId: true } } },
    })
    if (existing && existing.members.some((m) => m.userId === session.sub)) {
      return NextResponse.json({ conversation: { id: existing.id } }, { status: 200 })
    }

    const allowed = await allowedRecipients(session, [recipientId])
    if (!allowed.has(recipientId)) {
      return NextResponse.json({ message: "You can't message this person" }, { status: 403 })
    }

    const conversation = existing
      ? await prisma.conversation.update({
          where: { id: existing.id },
          data: { members: { create: { userId: session.sub } } },
          select: { id: true },
        })
      : await prisma.conversation.upsert({
          // Two people pressing "message" at once land on the same row.
          where: { directKey },
          create: {
            type: "DIRECT",
            directKey,
            createdById: session.sub,
            members: { create: [{ userId: session.sub }, { userId: recipientId }] },
          },
          update: {},
          select: { id: true },
        })

    return NextResponse.json({ conversation }, { status: 201 })
  } catch (err) {
    console.error("[POST /api/messages/conversations]", err)
    return NextResponse.json({ message: "Internal server error" }, { status: 500 })
  }
}

export const GET = withAudit(handleGET)
export const POST = withAudit(handlePOST)
