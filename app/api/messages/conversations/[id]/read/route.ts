import { NextRequest, NextResponse } from "next/server"
import { getSession } from "@/lib/auth"
import { withAudit } from "@/lib/audit"
import { markRead, membershipOf } from "@/lib/messaging"

/** The member has seen everything in the conversation (it is open on their screen). */
async function handlePOST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 })
    const { id } = await params
    if (!(await membershipOf(id, session.sub))) {
      return NextResponse.json({ message: "Conversation not found" }, { status: 404 })
    }
    await markRead(id, session.sub)
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error("[POST /api/messages/conversations/[id]/read]", err)
    return NextResponse.json({ message: "Internal server error" }, { status: 500 })
  }
}

export const POST = withAudit(handlePOST)
