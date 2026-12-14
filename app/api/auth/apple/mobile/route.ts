import { NextRequest, NextResponse } from "next/server"
import prisma from "@/lib/prisma"
import { withAudit } from "@/lib/audit"
import { recordLogin } from "@/lib/activity-tracking"
import { setSessionCookie, signToken } from "@/lib/auth"
import {
  exchangeAppleCode,
  setPendingAppleCookie,
  signPendingAppleToken,
  verifyAppleIdentityToken,
} from "@/lib/apple-sign-in"

type Body = {
  identityToken?: string
  authorizationCode?: string | null
  nonce?: string
  fullName?: string | null
}

const NAME_MAX = 100

// POST /api/auth/apple/mobile — "Sign in with Apple" from the iOS app (lib/apple-sign-in.ts).
// Signs an existing account in (session cookie, { status: "signed-in" }), or starts a new student
// account: a short-lived "finish signing up" cookie and { status: "needs-signup" }, followed by
// POST /api/auth/apple/complete. Same replies as the Google exchange, so the app treats both alike.
async function handlePOST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Body
    if (!body.identityToken || !body.nonce) {
      return NextResponse.json({ message: "Invalid request" }, { status: 400 })
    }

    const identity = await verifyAppleIdentityToken(body.identityToken, body.nonce)
    if (!identity) {
      return NextResponse.json({ message: "Apple sign-in could not be checked. Please try again." }, { status: 401 })
    }

    // Someone who signed in with Apple before, or who already has an account with this email.
    const existing =
      (await prisma.user.findUnique({ where: { appleId: identity.appleId } })) ??
      (identity.email
        ? await prisma.user.findFirst({ where: { email: { equals: identity.email, mode: "insensitive" } } })
        : null)

    // Apple's one-time code is only good for a few minutes, so trade it now (for revoking on deletion).
    const refreshToken = await exchangeAppleCode(body.authorizationCode)

    if (existing) {
      const user =
        existing.appleId === identity.appleId && !refreshToken
          ? existing
          : await prisma.user.update({
              where: { id: existing.id },
              data: {
                ...(existing.appleId ? {} : { appleId: identity.appleId }),
                ...(refreshToken ? { appleRefreshToken: refreshToken } : {}),
              },
            })
      const token = await signToken({ sub: user.id, name: user.name, email: user.email, role: user.role })
      await recordLogin(req, { method: "APPLE", email: user.email, userId: user.id, success: true })
      const res = NextResponse.json({ status: "signed-in" })
      setSessionCookie(res, token)
      return res
    }

    // Apple puts an email (possibly a private relay address) in the token the first time someone signs in.
    if (!identity.email) {
      return NextResponse.json(
        { message: "Apple didn't share an email address, so we can't create an account. Please sign up with your email instead." },
        { status: 400 },
      )
    }

    // Apple sends the name only once and the person may hide it; Apple's rules say not to ask again.
    const fullName = body.fullName?.trim().slice(0, NAME_MAX) || ""
    const pending = { appleId: identity.appleId, email: identity.email, name: fullName || "Student", refreshToken }
    const res = NextResponse.json({ status: "needs-signup", name: fullName, email: identity.email })
    setPendingAppleCookie(res, await signPendingAppleToken(pending))
    return res
  } catch (err) {
    console.error("[POST /api/auth/apple/mobile]", err)
    return NextResponse.json({ message: "Internal server error" }, { status: 500 })
  }
}

export const POST = withAudit(handlePOST)
