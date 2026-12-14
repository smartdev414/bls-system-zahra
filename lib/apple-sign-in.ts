import { createHash } from "crypto"
import { SignJWT, createRemoteJWKSet, importPKCS8, jwtVerify } from "jose"
import { cookies } from "next/headers"
import type { NextResponse } from "next/server"

// "Sign in with Apple" for the Deaf Signs iOS app.
//
// The app shows Apple's native sign-in sheet and sends us the signed identity token Apple returned.
// We check it against Apple's public keys, that it was issued to our app (aud = the bundle ID), and
// that its nonce is the SHA-256 of the one-time value the app sends alongside it, so a token caught
// on its way somewhere else can't be replayed here.
//
// Apple also requires that deleting an account revokes the Apple sign-in. That needs a refresh token,
// which we get by trading the one-time authorization code with Apple's REST API. The REST API is
// signed with a "Sign in with Apple" key from the Apple Developer account (APPLE_TEAM_ID,
// APPLE_KEY_ID, APPLE_PRIVATE_KEY); without those, sign-in still works and revoking is skipped.

const SECRET = new TextEncoder().encode(process.env.JWT_SECRET ?? "bsl-dev-secret-change-in-production")
const APPLE = "https://appleid.apple.com"
const APPLE_KEYS = createRemoteJWKSet(new URL(`${APPLE}/auth/keys`))
const PENDING_COOKIE = "bsl-pending-apple"

/** The iOS app's bundle ID: the `aud` of its identity tokens and the client_id for Apple's REST API. */
export function appleClientId(): string {
  return process.env.APPLE_CLIENT_ID || "uk.co.deafsigns.app"
}

export type AppleIdentity = {
  /** Apple's stable id for this person in our app (the token's `sub`). */
  appleId: string
  /** Verified by Apple; may be a private relay address. Null if the token carries none. */
  email: string | null
}

const truthy = (value: unknown) => value === true || value === "true"

/** The identity in an Apple identity token, or null when the token is invalid, expired, not ours or replayed. */
export async function verifyAppleIdentityToken(identityToken: string, nonce: string): Promise<AppleIdentity | null> {
  try {
    const { payload } = await jwtVerify(identityToken, APPLE_KEYS, { issuer: APPLE, audience: appleClientId() })
    const expectedNonce = createHash("sha256").update(nonce).digest("hex")
    if (typeof payload.sub !== "string" || !payload.sub || payload.nonce !== expectedNonce) return null
    const email = typeof payload.email === "string" && truthy(payload.email_verified) ? payload.email : null
    return { appleId: payload.sub, email }
  } catch {
    return null
  }
}

/** The short-lived client secret Apple's REST API wants, or null when the Apple key isn't configured. */
async function clientSecret(): Promise<string | null> {
  const teamId = process.env.APPLE_TEAM_ID
  const keyId = process.env.APPLE_KEY_ID
  const privateKey = process.env.APPLE_PRIVATE_KEY
  if (!teamId || !keyId || !privateKey) return null
  // Env files hold the .p8 key on one line with literal \n.
  const key = await importPKCS8(privateKey.replace(/\\n/g, "\n"), "ES256")
  return new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: keyId })
    .setIssuer(teamId)
    .setSubject(appleClientId())
    .setAudience(APPLE)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(key)
}

/** Trades the app's one-time authorization code for a refresh token. Null when not configured or refused. */
export async function exchangeAppleCode(code: string | null | undefined): Promise<string | null> {
  if (!code) return null
  try {
    const secret = await clientSecret()
    if (!secret) return null
    const res = await fetch(`${APPLE}/auth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: appleClientId(), client_secret: secret, code, grant_type: "authorization_code" }),
    })
    if (!res.ok) {
      console.error("[apple-sign-in] code exchange failed", res.status, await res.text().catch(() => ""))
      return null
    }
    const data = (await res.json()) as { refresh_token?: string }
    return data.refresh_token ?? null
  } catch (err) {
    console.error("[apple-sign-in] code exchange failed", err)
    return null
  }
}

/** Revokes the Apple sign-in behind a refresh token (on account deletion). Never throws. */
export async function revokeAppleToken(refreshToken: string | null | undefined): Promise<void> {
  if (!refreshToken) return
  try {
    const secret = await clientSecret()
    if (!secret) {
      console.warn("[apple-sign-in] APPLE_TEAM_ID / APPLE_KEY_ID / APPLE_PRIVATE_KEY not set; Apple token not revoked")
      return
    }
    const res = await fetch(`${APPLE}/auth/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: appleClientId(),
        client_secret: secret,
        token: refreshToken,
        token_type_hint: "refresh_token",
      }),
    })
    if (!res.ok) console.error("[apple-sign-in] revoke failed", res.status, await res.text().catch(() => ""))
  } catch (err) {
    console.error("[apple-sign-in] revoke failed", err)
  }
}

// ─── New account waiting for "I agree" (like the pending Google cookie in lib/auth.ts) ─────────

export type PendingApple = {
  appleId: string
  email: string
  name: string
  /** Apple refresh token, when the Apple key is configured. The cookie is httpOnly and lives 15 minutes. */
  refreshToken: string | null
}

export async function signPendingAppleToken(pending: PendingApple): Promise<string> {
  return new SignJWT({ ...pending, type: "pending-apple" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("15m")
    .sign(SECRET)
}

export async function readPendingApple(): Promise<PendingApple | null> {
  const token = (await cookies()).get(PENDING_COOKIE)?.value
  if (!token) return null
  try {
    const { payload } = await jwtVerify(token, SECRET)
    if (payload.type !== "pending-apple") return null
    return payload as unknown as PendingApple
  } catch {
    return null
  }
}

export function setPendingAppleCookie(res: NextResponse, token: string): void {
  res.cookies.set(PENDING_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 60 * 15,
    path: "/",
  })
}

export function clearPendingAppleCookie(res: NextResponse): void {
  res.cookies.delete(PENDING_COOKIE)
}
