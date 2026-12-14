import Pusher from "pusher-js"
import { realtimeClientOptions } from "@/lib/realtime-config"

let _client: Pusher | null = null

/** The browser's one live connection (self-hosted Soketi or Pusher — see lib/realtime-config.ts). */
export function getPusherClient(): Pusher {
  if (!_client) {
    const options = realtimeClientOptions()
    if (!options) throw new Error("Live updates are not configured (NEXT_PUBLIC_PUSHER_KEY)")
    const { key, ...rest } = options
    _client = new Pusher(key, {
      ...rest,
      auth: {
        headers: { "Content-Type": "application/json" },
      },
    })
  }
  return _client
}
