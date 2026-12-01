import { NextRequest, NextResponse } from "next/server"
import bcrypt from "bcryptjs"
import prisma from "@/lib/prisma"
import { getSession } from "@/lib/auth"
import { withAudit } from "@/lib/audit"

const MIN_PASSWORD_LENGTH = 8
const MAX_PASSWORD_LENGTH = 200

/**
 * POST /api/admin/users/[id]/password — an administrator sets a new password
 * for someone, e.g. a student locked out who cannot get the reset email.
 * The admin passes it on to them; any reset links still out are cancelled.
 * Administrators only (not the support team), and not for their own account,
 * which they change themselves.
 */
async function handlePOST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 })
    if (session.role !== "ADMIN") {
      return NextResponse.json({ message: "Only an administrator can reset a password" }, { status: 403 })
    }

    const { id } = await params
    if (id === session.sub) {
      return NextResponse.json({ message: "Change your own password in Settings" }, { status: 400 })
    }

    const { password } = (await req.json().catch(() => ({}))) as { password?: unknown }
    if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
      return NextResponse.json(
        { message: `The password must be at least ${MIN_PASSWORD_LENGTH} characters` },
        { status: 400 },
      )
    }
    if (password.length > MAX_PASSWORD_LENGTH) {
      return NextResponse.json({ message: "That password is too long" }, { status: 400 })
    }

    const user = await prisma.user.findUnique({ where: { id }, select: { id: true } })
    if (!user) return NextResponse.json({ message: "User not found" }, { status: 404 })

    const passwordHash = await bcrypt.hash(password, 12)
    await prisma.$transaction([
      prisma.user.update({ where: { id }, data: { passwordHash } }),
      // A reset link emailed earlier must not undo this one.
      prisma.passwordResetToken.updateMany({
        where: { userId: id, usedAt: null },
        data: { usedAt: new Date() },
      }),
    ])

    return NextResponse.json({ message: "Password reset" })
  } catch (err) {
    console.error("[POST /api/admin/users/[id]/password]", err)
    return NextResponse.json({ message: "Internal server error" }, { status: 500 })
  }
}

export const POST = withAudit(handlePOST)
