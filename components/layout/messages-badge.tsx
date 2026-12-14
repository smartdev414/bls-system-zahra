"use client"

import { useEffect, useSyncExternalStore } from "react"
import { MessageSquare } from "lucide-react"
import { toast } from "sonner"
import { getPusherClient } from "@/lib/pusher-client"
import { messagesPath } from "@/lib/messaging-shared"

// Unread messages, kept in one place for every badge on the page (the nav
// link, the phone menu, the header button) so they agree and fetch once.
//
// Deaf members can't hear a "ding", so a new message is also announced
// visually: a toast with the sender, the first line and how many messages
// are unread, the tab title flashing while the tab is in the background, a
// desktop notification when the site is not in front, and a short vibration
// on phones. The thread that is open on screen is not announced.
//
// The unread number also shows in the tab title, "(3) Teach Me Sign", and on
// the app icon when the site is installed.

let unread = 0
let startedFor: string | null = null
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

function refresh(): Promise<number> {
  return fetch("/api/messages/unread")
    .then((r) => r.json())
    .then((d: { count: number }) => {
      unread = d.count ?? 0
      emit()
      showCount()
      return unread
    })
    .catch(() => unread)
}

/** The conversation open in the messaging screen, which needs no alert. */
let openConversationId: string | null = null
export function setOpenConversation(id: string | null) {
  openConversationId = id
}

type NewMessageEvent = {
  conversationId: string
  messageId?: string
  senderId: string
  senderName: string
  title: string
  type: "DIRECT" | "GROUP"
  preview: string
  hasVideo: boolean
}

function start(userId: string, role: string) {
  if (startedFor === userId) return
  startedFor = userId
  watchTitle()
  void refresh()
  window.addEventListener("messages-read", () => void refresh())
  // A slow safety net for when the live connection is blocked or down.
  setInterval(() => { if (document.visibilityState === "visible") void refresh() }, 60_000)
  try {
    // Never unsubscribed: other listeners share this personal channel.
    const ch = getPusherClient().subscribe(`private-user-${userId}`)
    ch.bind("messages-read", refresh)
    ch.bind("conversation-updated", refresh)
    ch.bind("new-message", (e: NewMessageEvent) => {
      const counted = refresh()
      if (e.senderId === userId) return
      const viewing = e.conversationId === openConversationId && document.visibilityState === "visible"
      if (!viewing) void counted.then((total) => alertNewMessage(e, role, total))
    })
  } catch (err) {
    // Live updates not configured — the badge still works from the polling above.
    console.warn("[messages] live updates unavailable", err)
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useUnreadMessages(userId: string, role: string): number {
  useEffect(() => {
    if (userId) start(userId, role)
  }, [userId, role])
  return useSyncExternalStore(subscribe, () => unread, () => 0)
}

// ─── Visual alerts ───────────────────────────────────────────────────────────

const countLabel = (n: number) => (n > 99 ? "99+" : String(n))
const COUNT_PREFIX = /^\(\d+\+?\) /

// The tab title: "(3) Teach Me Sign", flashing a "sent a message" line while
// the tab is in the background. Next.js rewrites the title on every page
// change, so the count is put back whenever that happens.
let pageTitle = ""
let lastWritten = ""
let flashText: string | null = null
let flashOn = false
let flashTimer: ReturnType<typeof setInterval> | null = null

function renderTitle() {
  const want = flashText && flashOn
    ? flashText
    : unread > 0 ? `(${countLabel(unread)}) ${pageTitle}` : pageTitle
  lastWritten = want
  if (document.title !== want) document.title = want
}

let watching = false
function watchTitle() {
  if (watching) return
  watching = true
  pageTitle = document.title.replace(COUNT_PREFIX, "")
  new MutationObserver(() => {
    const t = document.title
    if (t === lastWritten || t === flashText) return
    pageTitle = t.replace(COUNT_PREFIX, "")
    renderTitle()
  }).observe(document.head, { subtree: true, childList: true, characterData: true })
}

/** The unread number in the tab title and on the installed app's icon. */
function showCount() {
  renderTitle()
  const nav = navigator as Navigator & { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> }
  ;(unread > 0 ? nav.setAppBadge?.(unread) : nav.clearAppBadge?.())?.catch(() => {})
}

function flashTitle(text: string) {
  if (document.visibilityState === "visible") return
  flashText = text
  if (flashTimer) return
  flashTimer = setInterval(() => {
    flashOn = !flashOn
    renderTitle()
  }, 1000)
  const stop = () => {
    if (document.visibilityState !== "visible") return
    if (flashTimer) clearInterval(flashTimer)
    flashTimer = null
    flashText = null
    flashOn = false
    renderTitle()
    document.removeEventListener("visibilitychange", stop)
  }
  document.addEventListener("visibilitychange", stop)
}

/**
 * A desktop (system) notification while the site is open but not in front.
 * A device signed up for push already gets one from the server, even with
 * the site closed, so this covers the rest. Shown by one tab only.
 */
async function desktopNotify(e: NewMessageEvent, who: string, body: string, href: string) {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return
  if (document.visibilityState === "visible" && document.hasFocus()) return
  try {
    const key = `msg-notified:${e.messageId ?? `${e.conversationId}:${Date.now()}`}`
    if (localStorage.getItem(key)) return
    localStorage.setItem(key, "1")
    setTimeout(() => localStorage.removeItem(key), 60_000)
  } catch { /* storage blocked: at worst two tabs each show it */ }

  const reg = await navigator.serviceWorker?.getRegistration().catch(() => undefined)
  if (await reg?.pushManager?.getSubscription().catch(() => null)) return
  const options = {
    body,
    icon: "/icons/icon-192.png",
    badge: "/icons/badge-96.png",
    // The same tag as the server's push: one notification per conversation.
    tag: `conversation-${e.conversationId}`,
    renotify: true,
    data: { url: href },
  } as NotificationOptions
  try {
    if (reg) return void (await reg.showNotification(who, options))
    const n = new Notification(who, options)
    n.onclick = () => { window.focus(); window.location.href = href; n.close() }
  } catch { /* not allowed here; the toast still shows */ }
}

function alertNewMessage(e: NewMessageEvent, role: string, total: number) {
  const who = e.type === "GROUP" ? `${e.senderName} in ${e.title}` : e.senderName
  const href = `${messagesPath(role)}?conversation=${e.conversationId}`
  const preview = e.preview || (e.hasVideo ? "🎥 Sent a sign video" : "New message")
  const count = total > 0 ? `${countLabel(total)} unread message${total === 1 ? "" : "s"}` : ""
  toast(who, {
    description: (
      <span className="flex flex-col gap-1">
        <span className="line-clamp-2">{preview}</span>
        {count && (
          <span className="inline-flex w-fit items-center rounded-full bg-primary px-2 py-0.5 text-[11px] font-bold text-primary-foreground">
            {count}
          </span>
        )}
      </span>
    ),
    icon: <MessageSquare className="size-4 text-primary" />,
    duration: 8000,
    action: { label: "Open", onClick: () => { window.location.href = href } },
  })
  flashTitle(`💬 ${e.senderName} sent a message`)
  void desktopNotify(e, who, count ? `${preview}\n${count}` : preview, href)
  try { navigator.vibrate?.([180, 80, 180]) } catch { /* not supported */ }
}

// ─── Badges ──────────────────────────────────────────────────────────────────

export function MessagesBadge({ userId, role }: { userId: string; role: string }) {
  const count = useUnreadMessages(userId, role)
  if (count === 0) return null
  return (
    <span
      className="ml-1 inline-flex items-center justify-center rounded-full bg-primary text-primary-foreground text-[10px] font-bold min-w-[16px] h-4 px-1 leading-none"
      aria-label={`${count} unread`}
    >
      {count > 99 ? "99+" : count}
    </span>
  )
}
