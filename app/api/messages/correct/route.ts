import { NextRequest, NextResponse } from "next/server"
import { getSession } from "@/lib/auth"
import { withAudit } from "@/lib/audit"
import { MAX_BODY_LENGTH, MAX_SUBJECT_LENGTH } from "@/lib/messaging-shared"
import { MESSAGE_MODES, correctMessage, messageGrammarConfigured, type MessageMode } from "@/lib/message-grammar"

/**
 * POST /api/messages/correct — "Improve English" in the message box, for
 * admins and tutors only. Body: `{ text, subject?, mode? }`, where mode is
 * "fix" (spelling and grammar only, the default) or a tone to reword in.
 *
 * Answers `{ text, subject }` with each corrected, or null where there is
 * nothing to change. A model that is down or not configured answers 200 with
 * `available: false` or `failed: true`, so the composer can say so; the
 * message can always be sent as written.
 */

/** Who may use it. Support staff and students are not offered it. */
const ROLES = new Set(["ADMIN", "TUTOR"])

// Per-user ceiling, so a stuck client cannot run up the model bill. In
// memory: it resets on deploy and is per instance, which is fine for a ceiling.
const WINDOW_MS = 60_000
const MAX_PER_WINDOW = 15
const recent = new Map<string, number[]>()

function overLimit(userId: string): boolean {
  const now = Date.now()
  const calls = (recent.get(userId) ?? []).filter((t) => now - t < WINDOW_MS)
  const over = calls.length >= MAX_PER_WINDOW
  if (!over) calls.push(now)
  recent.set(userId, calls)
  return over
}

async function handlePOST(req: NextRequest) {
  const session = await getSession()
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 })
  if (!ROLES.has(session.role)) return NextResponse.json({ message: "Forbidden" }, { status: 403 })

  if (!messageGrammarConfigured()) return NextResponse.json({ available: false, text: null, subject: null })

  const body = await req.json().catch(() => null) as { text?: unknown; subject?: unknown; mode?: unknown } | null
  const mode = (body?.mode ?? "fix") as MessageMode
  if (!MESSAGE_MODES.includes(mode)) return NextResponse.json({ message: "Unknown mode" }, { status: 400 })
  const text = typeof body?.text === "string" ? body.text.trim() : ""
  const subject = typeof body?.subject === "string" ? body.subject.trim() : ""
  if (!text && !subject) return NextResponse.json({ message: "Write a message first" }, { status: 400 })
  if (text.length > MAX_BODY_LENGTH || subject.length > MAX_SUBJECT_LENGTH) {
    return NextResponse.json({ message: "This message is too long to check" }, { status: 413 })
  }

  if (overLimit(session.sub)) {
    return NextResponse.json({ message: "Too many requests — try again in a minute" }, { status: 429 })
  }

  try {
    const [newText, newSubject] = await Promise.all([
      text ? correctMessage(text, mode, { signal: req.signal }) : null,
      subject ? correctMessage(subject, mode, { kind: "subject", signal: req.signal }) : null,
    ])
    return NextResponse.json({
      available: true,
      text: newText && newText !== text ? newText : null,
      subject: newSubject && newSubject !== subject ? newSubject : null,
    })
  } catch (err) {
    // The writer left and the browser dropped the request: not a failure.
    if (!req.signal.aborted) console.error("[POST /api/messages/correct]", err)
    return NextResponse.json({ available: true, text: null, subject: null, failed: true })
  }
}

export const POST = withAudit(handlePOST)
