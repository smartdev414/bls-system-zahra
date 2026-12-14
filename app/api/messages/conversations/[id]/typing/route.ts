import { NextRequest, NextResponse } from "next/server"
import { getSession } from "@/lib/auth"
import { membershipOf, safeTrigger } from "@/lib/messaging"
import type { TypingEvent } from "@/lib/messaging-shared"

/**
 * "Sam is typing…" / "Sam is recording a sign video…". Deaf members can't
 * hear someone about to reply, so the thread shows it. The browser sends this
 * every few seconds while it lasts and `idle` when it stops; viewers also let
 * it lapse on their own if the updates stop.
 *
 * Not audited: it fires every few seconds while someone writes.
 */
export async function POST(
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
    const { state } = await req.json().catch(() => ({})) as { state?: string }
    const event: TypingEvent = {
      userId: session.sub,
      name: session.name,
      state: state === "recording" || state === "idle" ? state : "typing",
    }
    await safeTrigger(`private-conversation-${id}`, "typing", event)
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error("[POST /api/messages/conversations/[id]/typing]", err)
    return NextResponse.json({ message: "Internal server error" }, { status: 500 })
  }
}
