import { NextRequest, NextResponse } from "next/server"
import prisma from "@/lib/prisma"
import { dashboardPath, PENDING_PATH, setSessionCookie, signToken } from "@/lib/auth"
import { withAudit } from "@/lib/audit"
import { recordLogin } from "@/lib/activity-tracking"
import { notifyStaffOfSignup, studentApprovalRequired } from "@/lib/account-approval"
import { clearPendingAppleCookie, readPendingApple } from "@/lib/apple-sign-in"

// POST /api/auth/apple/complete { role: "STUDENT", agreed: true } — finishes a new account started by
// POST /api/auth/apple/mobile, like /api/auth/google/complete. Tutor accounts are set up on the website.
async function handlePOST(req: NextRequest) {
  try {
    const { role, agreed } = (await req.json().catch(() => ({}))) as { role?: string; agreed?: boolean }
    if (role !== "STUDENT") {
      return NextResponse.json({ message: "Tutor accounts are set up on the website." }, { status: 400 })
    }
    if (!agreed) {
      return NextResponse.json({ message: "You must accept the terms" }, { status: 400 })
    }

    const pending = await readPendingApple()
    if (!pending) {
      return NextResponse.json(
        { message: "Session expired. Please try signing in with Apple again." },
        { status: 400 },
      )
    }

    // If the account was created in the meantime, just link it and sign in.
    const existing =
      (await prisma.user.findUnique({ where: { appleId: pending.appleId } })) ??
      (await prisma.user.findFirst({ where: { email: { equals: pending.email, mode: "insensitive" } } }))
    if (existing) {
      const user = await prisma.user.update({
        where: { id: existing.id },
        data: {
          appleId: pending.appleId,
          ...(pending.refreshToken ? { appleRefreshToken: pending.refreshToken } : {}),
        },
      })
      const token = await signToken({ sub: user.id, name: user.name, email: user.email, role: user.role })
      await recordLogin(req, { method: "APPLE", email: user.email, userId: user.id, success: true })
      const res = NextResponse.json({ redirectTo: dashboardPath(user.role) })
      setSessionCookie(res, token)
      clearPendingAppleCookie(res)
      return res
    }

    // Anyone signing up on their own as a student waits for staff approval.
    const awaiting = await studentApprovalRequired()

    const user = await prisma.user.create({
      data: {
        name: pending.name,
        email: pending.email,
        passwordHash: null,
        appleId: pending.appleId,
        appleRefreshToken: pending.refreshToken,
        role: "STUDENT",
        status: awaiting ? "PENDING" : "ACTIVE",
      },
    })

    if (awaiting) void notifyStaffOfSignup(user)

    const token = await signToken({ sub: user.id, name: user.name, email: user.email, role: user.role })
    await recordLogin(req, { method: "REGISTER", email: user.email, userId: user.id, success: true })

    const res = NextResponse.json(
      { redirectTo: awaiting ? PENDING_PATH : dashboardPath(user.role), pending: awaiting },
      { status: 201 },
    )
    setSessionCookie(res, token)
    clearPendingAppleCookie(res)
    return res
  } catch (err) {
    console.error("[POST /api/auth/apple/complete]", err)
    return NextResponse.json({ message: "Internal server error" }, { status: 500 })
  }
}

export const POST = withAudit(handlePOST)
