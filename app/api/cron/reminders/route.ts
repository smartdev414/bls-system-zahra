import { NextRequest, NextResponse } from "next/server"
import { runReminders } from "@/lib/reminders"
import { runAnswerVideoDeletions } from "@/lib/test-recordings"
import { fixAnswerVideosSoon } from "@/lib/answer-video-format"

// Reminders read the clock and the database every time; never cache this.
export const dynamic = "force-dynamic"
export const maxDuration = 60

/**
 * GET /api/cron/reminders — sends the automatic reminders (lib/reminders.ts),
 * deletes students' test recordings once their week to download them is up, and
 * rewrites test recordings that some players can't start (lib/answer-video-format.ts).
 *
 * Called every 10 minutes by the scheduler (Vercel Cron, or any cron hitting
 * this URL) with `Authorization: Bearer $CRON_SECRET`. Without CRON_SECRET set
 * the route stays shut, so nobody else can trigger a wave of notifications.
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret) return NextResponse.json({ message: "Reminders are not configured" }, { status: 503 })
  if (req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 })
  }

  try {
    // Runs on in the background: test recordings some players can't start.
    fixAnswerVideosSoon()
    const sent = await runReminders()
    const answerVideos = await runAnswerVideoDeletions().catch((err) => {
      console.error("[cron] test recordings", err)
      return null
    })
    return NextResponse.json({ sent, answerVideos })
  } catch (err) {
    console.error("[GET /api/cron/reminders]", err)
    return NextResponse.json({ message: "Internal server error" }, { status: 500 })
  }
}
