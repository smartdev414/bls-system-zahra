import type { Options } from "pusher-js"

/**
 * Where browsers open their live connection (messages, badges, "your class is
 * starting" alerts…). Client-safe.
 *
 * Self-hosted (production): Soketi, a Pusher-compatible server running next to
 * the app on the OVH server, reached through Caddy on the site's own domain at
 * /app/* (deploy/docker-compose.yml, deploy/Caddyfile). Set
 * NEXT_PUBLIC_PUSHER_WS_HOST to that domain. Soketi speaks WebSocket only —
 * no HTTP streaming / polling fallbacks — so on networks that block
 * WebSockets the messaging screen polls instead (components/messaging).
 *
 * Pusher's cloud (when NEXT_PUBLIC_PUSHER_WS_HOST is not set): the original
 * setup, kept so a local or test copy can still point at a Pusher account.
 *
 * NEXT_PUBLIC_* values are baked in at build time (deploy/release.sh).
 */
export function realtimeClientOptions(): Options & { key: string } | null {
  const key = process.env.NEXT_PUBLIC_PUSHER_KEY
  if (!key) return null
  const wsHost = process.env.NEXT_PUBLIC_PUSHER_WS_HOST

  if (wsHost) {
    const port = Number(process.env.NEXT_PUBLIC_PUSHER_WS_PORT) || 443
    // TLS unless explicitly off (only for a local test against a bare Soketi).
    const tls = process.env.NEXT_PUBLIC_PUSHER_WS_TLS !== "false"
    return {
      key,
      // pusher-js insists on a cluster; with wsHost set it is not used.
      cluster: process.env.NEXT_PUBLIC_PUSHER_CLUSTER || "self-hosted",
      wsHost,
      wsPort: port,
      wssPort: port,
      forceTLS: tls,
      // WebSocket only (Soketi has no HTTP fallbacks). With forceTLS, pusher-js
      // encrypts its "ws" transport itself; "wss" is only its non-TLS fallback.
      enabledTransports: ["ws", "wss"],
      disableStats: true,
      authEndpoint: "/api/pusher/auth",
      authTransport: "ajax",
    }
  }

  const cluster = process.env.NEXT_PUBLIC_PUSHER_CLUSTER
  if (!cluster) return null
  return {
    key,
    cluster,
    authEndpoint: "/api/pusher/auth",
    authTransport: "ajax",
    // Everything on 443. Corporate proxies routinely allow only 80/443, and a
    // cleartext attempt on another port is dropped without explanation.
    forceTLS: true,
    // Transport order matters on locked-down networks. WebSockets are tried
    // first because they are the right tool, but many inspection proxies
    // strip the Upgrade header — so the HTTP-based transports are listed
    // explicitly as fallbacks. Without them, a student on such a network
    // silently loses message badges and "your class is starting" alerts, with
    // no error anywhere to explain why.
    enabledTransports: ["ws", "wss", "xhr_streaming", "xhr_polling", "sockjs"],
  }
}
