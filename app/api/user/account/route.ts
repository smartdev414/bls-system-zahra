import { NextResponse } from "next/server"
import { clearSessionCookie, getAccountSession } from "@/lib/auth"
import { withAudit } from "@/lib/audit"
import { deleteUserAccount } from "@/lib/delete-user"

// DELETE /api/user/account — people delete their own account (the phone app's Settings and waiting
// screen; App Store guideline 5.1.1(v)). Students still waiting for approval, turned down or
// suspended can delete theirs too. Staff accounts are removed by an administrator.
async function handleDELETE() {
  try {
    const found = await getAccountSession()
    if (!found) return NextResponse.json({ message: "Unauthorized" }, { status: 401 })
    const { session } = found
    if (session.role !== "STUDENT" && session.role !== "TUTOR") {
      return NextResponse.json({ message: "Staff accounts are deleted by an administrator." }, { status: 403 })
    }

    const result = await deleteUserAccount(session.sub)
    if (!result.ok && result.reason === "not-found") {
      const res = NextResponse.json({ message: "Account not found" }, { status: 404 })
      clearSessionCookie(res)
      return res
    }
    if (!result.ok) {
      return NextResponse.json(
        {
          message: `You still teach ${result.owned}. Please contact us so we can hand them over, and we'll delete your account.`,
        },
        { status: 409 },
      )
    }

    const res = NextResponse.json({ message: "Account deleted" })
    clearSessionCookie(res)
    return res
  } catch (err) {
    console.error("[DELETE /api/user/account]", err)
    return NextResponse.json({ message: "Internal server error" }, { status: 500 })
  }
}

export const DELETE = withAudit(handleDELETE)
