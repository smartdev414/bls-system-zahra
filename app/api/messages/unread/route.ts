import { NextResponse } from "next/server"
import { getSession } from "@/lib/auth"
import { withAudit } from "@/lib/audit"
import { unreadCounts } from "@/lib/messaging"

async function handleGET() {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ count: 0 })
    const counts = await unreadCounts(session.sub)
    let count = 0
    for (const n of counts.values()) count += n
    return NextResponse.json({ count })
  } catch {
    return NextResponse.json({ count: 0 })
  }
}

export const GET = withAudit(handleGET)
