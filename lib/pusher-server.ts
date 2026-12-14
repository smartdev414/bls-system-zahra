import Pusher from "pusher"

/**
 * Sends live events to browsers and the mobile app.
 *
 * Production runs its own Pusher-compatible server, Soketi, in the same Docker
 * stack (PUSHER_HOST=soketi, PUSHER_PORT=6001): no connection or message caps.
 * It uses the same app id, key and secret as the Pusher account, so channel
 * sign-in (authorizeChannel) is valid for either.
 *
 * PUSHER_MIRROR_TO_CLOUD=yes also sends every event to the Pusher account
 * (NEXT_PUBLIC_PUSHER_CLUSTER) — for app builds that still connect there.
 * Turn it off once every phone has an app version that connects to Soketi.
 *
 * Without PUSHER_HOST, events go to Pusher's cloud only (the original setup).
 */

type Realtime = {
  trigger(channels: string | string[], event: string, data: unknown): Promise<void>
  authorizeChannel(socketId: string, channel: string): ReturnType<Pusher["authorizeChannel"]>
}

let _realtime: Realtime | null = null

function credentials() {
  return {
    appId: process.env.PUSHER_APP_ID!,
    key: process.env.NEXT_PUBLIC_PUSHER_KEY!,
    secret: process.env.PUSHER_SECRET!,
  }
}

function backends(): Pusher[] {
  const list: Pusher[] = []
  const host = process.env.PUSHER_HOST
  if (host) {
    list.push(new Pusher({
      ...credentials(),
      host,
      port: process.env.PUSHER_PORT || "6001",
      // Inside the Docker network: plain HTTP to the soketi container.
      useTLS: process.env.PUSHER_USE_TLS === "true",
    }))
  }
  const cloud = process.env.NEXT_PUBLIC_PUSHER_CLUSTER
  if ((!host || process.env.PUSHER_MIRROR_TO_CLOUD === "yes") && cloud && cloud !== "self-hosted") {
    list.push(new Pusher({ ...credentials(), cluster: cloud, useTLS: true }))
  }
  return list
}

// Singleton — reused across requests in the same server process
export function getPusher(): Realtime {
  if (!_realtime) {
    const list = backends()
    if (list.length === 0) throw new Error("Live updates are not configured (PUSHER_* settings)")
    _realtime = {
      async trigger(channels, event, data) {
        const results = await Promise.allSettled(list.map((p) => p.trigger(channels, event, data)))
        const failed = results.filter((r): r is PromiseRejectedResult => r.status === "rejected")
        // The first backend is the one browsers use; a mirror failing only gets logged.
        if (results[0].status === "rejected") throw results[0].reason
        for (const f of failed) console.error("[realtime] mirror send failed", f.reason)
      },
      // Pure signing with the shared secret — identical for every backend.
      authorizeChannel: (socketId, channel) => list[0].authorizeChannel(socketId, channel),
    }
  }
  return _realtime
}

/** Notify a user's personal channel (e.g. sidebar badge update) */
export async function triggerUserEvent(
  userId: string,
  event: string,
  payload: unknown,
) {
  await getPusher().trigger(`private-user-${userId}`, event, payload)
}
