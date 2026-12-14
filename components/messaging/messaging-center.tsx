"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useSearchParams } from "next/navigation"
import {
  ArrowLeft, Info, Loader2, MessageSquare, Plus, Search, Users, Video, Wifi, WifiOff,
} from "lucide-react"
import { toast } from "sonner"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"
import { getPusherClient } from "@/lib/pusher-client"
import { setOpenConversation } from "@/components/layout/messages-badge"
import {
  roleName,
  type ChatMessage, type ConversationDetail, type ConversationSummary, type ReadEvent, type TypingEvent,
} from "@/lib/messaging-shared"
import { Composer, type OutgoingMessage, type OutgoingPreview } from "./composer"
import { MessageThread, type LocalMessage } from "./message-thread"
import { NewConversationDialog } from "./new-conversation-dialog"
import { GroupInfoDialog } from "./group-info-dialog"
import { initials, relativeTime } from "./chat-client"

export type MessagingUser = { id: string; name: string; avatarUrl: string | null; role: string }

/** A typing note lapses if its sender stops sending updates (closed the tab, lost signal). */
const TYPING_TTL_MS = 7000
const POLL_WHEN_OFFLINE_MS = 10_000

/** The live connection, or null when it can't be set up — the screen then polls. */
function livePusher() {
  try {
    return getPusherClient()
  } catch (err) {
    console.warn("[messages] live updates unavailable", err)
    return null
  }
}

export default function MessagingCenter({ me }: { me: MessagingUser }) {
  const searchParams = useSearchParams()
  const [activeId, setActiveId] = useState<string | null>(() => searchParams.get("conversation"))
  const [connected, setConnected] = useState(false)
  const [search, setSearch] = useState("")
  const [filter, setFilter] = useState<"all" | "unread" | "groups">("all")
  const [newOpen, setNewOpen] = useState(false)
  const [infoOpen, setInfoOpen] = useState(false)

  // ── Conversation list ─────────────────────────────────────────────────────
  const [convs, setConvs] = useState<ConversationSummary[] | null>(null)
  const loadConvs = useCallback(async () => {
    try {
      const res = await fetch("/api/messages/conversations")
      if (!res.ok) throw new Error()
      const d = await res.json() as { conversations: ConversationSummary[] }
      setConvs(d.conversations)
    } catch {
      setConvs((c) => c ?? [])
    }
  }, [])
  useEffect(() => { void loadConvs() }, [loadConvs])

  // ── Open conversation ─────────────────────────────────────────────────────
  const [detail, setDetail] = useState<ConversationDetail | null>(null)
  const [messages, setMessages] = useState<LocalMessage[]>([])
  const [loadingDetail, setLoadingDetail] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [typing, setTyping] = useState<Record<string, TypingEvent & { at: number }>>({})
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null)
  const [recorderSignal, setRecorderSignal] = useState(0)
  const activeRef = useRef(activeId)
  activeRef.current = activeId

  const loadDetail = useCallback(async (id: string, { quiet = false } = {}) => {
    if (!quiet) setLoadingDetail(true)
    try {
      const res = await fetch(`/api/messages/conversations/${id}`)
      if (res.status === 404) {
        // Removed from the group, or it no longer exists.
        if (activeRef.current === id) { setActiveId(null); setDetail(null) }
        void loadConvs()
        return
      }
      if (!res.ok) throw new Error()
      const d = await res.json() as { conversation: ConversationDetail }
      if (activeRef.current !== id) return
      setDetail(d.conversation)
      setMessages((prev) => {
        const fresh = d.conversation.messages.map((m) => ({ ...m, status: "sent" as const }))
        const freshIds = new Set(fresh.map((m) => m.id))
        const firstAt = fresh[0]?.createdAt
        // Keep earlier pages the reader already loaded, and messages still on
        // their way (or failed) at the end.
        const older = firstAt
          ? prev.filter((m) => m.status === "sent" && m.conversationId === id && m.createdAt < firstAt && !freshIds.has(m.id))
          : []
        const pending = prev.filter((m) => m.status !== "sent" && m.conversationId === id)
        return [...older, ...fresh, ...pending]
      })
      setConvs((list) => list?.map((c) => (c.id === id ? { ...c, unreadCount: 0 } : c)) ?? list)
      window.dispatchEvent(new Event("messages-read"))
    } catch {
      if (!quiet) toast.error("Could not load messages")
    } finally {
      if (!quiet) setLoadingDetail(false)
    }
  }, [loadConvs])

  useEffect(() => {
    setOpenConversation(activeId)
    setReplyTo(null)
    setTyping({})
    setInfoOpen(false)
    if (!activeId) { setDetail(null); setMessages([]); return }
    setDetail((d) => (d?.id === activeId ? d : null))
    setMessages([])
    void loadDetail(activeId)
    // Keep the address in step so a refresh (or a notification link) reopens it.
    const url = new URL(window.location.href)
    url.searchParams.set("conversation", activeId)
    window.history.replaceState(null, "", url)
  }, [activeId, loadDetail])

  useEffect(() => () => setOpenConversation(null), [])

  // Coming back to the tab: what's on screen has now been seen.
  useEffect(() => {
    function onVisible() {
      const id = activeRef.current
      if (document.visibilityState !== "visible" || !id) return
      fetch(`/api/messages/conversations/${id}/read`, { method: "POST" })
        .then(() => {
          window.dispatchEvent(new Event("messages-read"))
          setConvs((list) => list?.map((c) => (c.id === id ? { ...c, unreadCount: 0 } : c)) ?? list)
        })
        .catch(() => {})
    }
    document.addEventListener("visibilitychange", onVisible)
    return () => document.removeEventListener("visibilitychange", onVisible)
  }, [])

  // ── Live: personal channel (list, badges) ─────────────────────────────────
  useEffect(() => {
    const pusher = livePusher()
    if (!pusher) return
    const onConnected = () => setConnected(true)
    const onDown = () => setConnected(false)
    pusher.connection.bind("connected", onConnected)
    pusher.connection.bind("disconnected", onDown)
    pusher.connection.bind("unavailable", onDown)
    pusher.connection.bind("error", onDown)
    setConnected(pusher.connection.state === "connected")

    // Shared with the header badge — unbind only our own handlers.
    const ch = pusher.subscribe(`private-user-${me.id}`)
    const onAny = () => { void loadConvs() }
    const onUpdated = (e: { conversationId: string }) => {
      void loadConvs()
      if (e.conversationId === activeRef.current) void loadDetail(e.conversationId, { quiet: true })
    }
    ch.bind("new-message", onAny)
    ch.bind("messages-read", onAny)
    ch.bind("conversation-updated", onUpdated)
    return () => {
      ch.unbind("new-message", onAny)
      ch.unbind("messages-read", onAny)
      ch.unbind("conversation-updated", onUpdated)
      pusher.connection.unbind("connected", onConnected)
      pusher.connection.unbind("disconnected", onDown)
      pusher.connection.unbind("unavailable", onDown)
      pusher.connection.unbind("error", onDown)
    }
  }, [me.id, loadConvs, loadDetail])

  // ── Live: the open conversation ───────────────────────────────────────────
  useEffect(() => {
    if (!activeId) return
    const pusher = livePusher()
    if (!pusher) return
    const name = `private-conversation-${activeId}`
    const ch = pusher.subscribe(name)

    ch.bind("new-message", (incoming: ChatMessage) => {
      setMessages((prev) => (prev.some((m) => m.id === incoming.id) ? prev : [...prev, { ...incoming, status: "sent" }]))
      setTyping((t) => without(t, incoming.senderId))
      if (incoming.senderId !== me.id && document.visibilityState === "visible") {
        fetch(`/api/messages/conversations/${activeId}/read`, { method: "POST" })
          .then(() => window.dispatchEvent(new Event("messages-read")))
          .catch(() => {})
      }
    })
    ch.bind("read", (e: ReadEvent) => {
      setDetail((d) => d && { ...d, members: d.members.map((m) => (m.id === e.userId ? { ...m, lastReadAt: e.lastReadAt } : m)) })
    })
    ch.bind("typing", (e: TypingEvent) => {
      if (e.userId === me.id) return
      setTyping((t) => {
        if (e.state === "idle") return without(t, e.userId)
        return { ...t, [e.userId]: { ...e, at: Date.now() } }
      })
    })
    ch.bind("message-deleted", (e: { id: string }) => {
      setMessages((prev) => prev.map((m) => (m.id === e.id ? markDeleted(m) : m)))
    })
    ch.bind("conversation-updated", () => { void loadDetail(activeId, { quiet: true }) })

    return () => {
      ch.unbind_all()
      pusher.unsubscribe(name)
    }
  }, [activeId, me.id, loadDetail])

  // No live connection (blocked network, or not configured): fetch instead, so
  // replies still show up within seconds rather than only on refresh.
  useEffect(() => {
    if (connected) return
    const t = setInterval(() => {
      if (document.visibilityState !== "visible") return
      void loadConvs()
      const id = activeRef.current
      if (id) void loadDetail(id, { quiet: true })
    }, POLL_WHEN_OFFLINE_MS)
    return () => clearInterval(t)
  }, [connected, loadConvs, loadDetail])

  // Typing notes lapse on their own.
  useEffect(() => {
    const t = setInterval(() => {
      setTyping((all) => {
        const now = Date.now()
        const kept = Object.fromEntries(Object.entries(all).filter(([, v]) => now - v.at < TYPING_TTL_MS))
        return Object.keys(kept).length === Object.keys(all).length ? all : kept
      })
    }, 2000)
    return () => clearInterval(t)
  }, [])

  // ── Sending ───────────────────────────────────────────────────────────────
  async function deliver(tempId: string, conversationId: string, payload: OutgoingMessage) {
    try {
      const res = await fetch(`/api/messages/conversations/${conversationId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })
      const d = await res.json().catch(() => ({})) as { message?: ChatMessage }
      if (!res.ok || !d.message) throw new Error()
      const real = d.message
      setMessages((prev) => {
        // The live channel may have delivered it first.
        if (prev.some((m) => m.id === real.id)) return prev.filter((m) => m.tempId !== tempId)
        return prev.map((m) => (m.tempId === tempId ? { ...real, status: "sent" } : m))
      })
      setConvs((list) => {
        if (!list) return list
        return list
          .map((c) => c.id === conversationId
            ? {
                ...c,
                lastMessageAt: real.createdAt,
                lastMessage: {
                  content: real.content, createdAt: real.createdAt, senderId: real.senderId,
                  senderName: real.sender.name, hasVideo: !!real.video, isRead: false,
                },
              }
            : c)
          .sort((a, b) => new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime())
      })
    } catch {
      setMessages((prev) => prev.map((m) => (m.tempId === tempId ? { ...m, status: "failed" } : m)))
      throw new Error("send failed")
    }
  }

  async function handleSend(payload: OutgoingMessage, preview: OutgoingPreview) {
    if (!activeId) return
    const tempId = `temp-${crypto.randomUUID()}`
    const temp: LocalMessage = {
      id: tempId,
      tempId,
      conversationId: activeId,
      senderId: me.id,
      kind: "USER",
      subject: preview.subject,
      body: preview.body,
      content: preview.body,
      video: null,
      localVideoUrl: preview.videoPreviewUrl,
      attachment: preview.attachment ? { url: "", ...preview.attachment } : null,
      replyTo: preview.replyTo,
      deleted: false,
      isRead: false,
      createdAt: new Date().toISOString(),
      sender: { id: me.id, name: me.name, avatarUrl: me.avatarUrl },
      status: "sending",
      payload,
    }
    setMessages((prev) => [...prev, temp])
    await deliver(tempId, activeId, payload)
  }

  function retry(m: LocalMessage) {
    if (!m.tempId || !m.payload) return
    setMessages((prev) => prev.map((x) => (x.tempId === m.tempId ? { ...x, status: "sending" } : x)))
    deliver(m.tempId, m.conversationId, m.payload).catch(() => {})
  }

  async function remove(m: ChatMessage) {
    if (!window.confirm("Delete this message for everyone?")) return
    const res = await fetch(`/api/messages/conversations/${m.conversationId}/messages/${m.id}`, { method: "DELETE" })
    if (!res.ok) { toast.error("Could not delete the message"); return }
    setMessages((prev) => prev.map((x) => (x.id === m.id ? markDeleted(x) : x)))
  }

  async function loadOlder() {
    const first = messages.find((m) => m.status === "sent")
    if (!activeId || !first) return
    setLoadingOlder(true)
    try {
      const res = await fetch(`/api/messages/conversations/${activeId}?before=${first.id}`)
      const d = await res.json() as { conversation: ConversationDetail }
      setMessages((prev) => [...d.conversation.messages.map((m) => ({ ...m, status: "sent" as const })), ...prev])
      setDetail((cur) => cur && { ...cur, hasMore: d.conversation.hasMore })
    } catch {
      toast.error("Could not load earlier messages")
    } finally {
      setLoadingOlder(false)
    }
  }

  // ── View ──────────────────────────────────────────────────────────────────
  const shown = useMemo(() => (convs ?? []).filter((c) => {
    if (filter === "unread" && c.unreadCount === 0) return false
    if (filter === "groups" && c.type !== "GROUP") return false
    return !search || c.title.toLowerCase().includes(search.toLowerCase())
  }), [convs, filter, search])

  const typingList = Object.values(typing)
  const chatOpen = !!activeId
  const isGroup = detail?.type === "GROUP"
  const other = detail && !isGroup ? detail.members.find((m) => m.id !== me.id) : null
  const onlineCount = detail ? detail.members.filter((m) => m.online && m.id !== me.id).length : 0

  return (
    <div className="-mx-6 -my-8 flex h-[calc(100dvh-4rem)]">
      {/* ── Conversations ─────────────────────────────────────────────── */}
      <aside className={cn("w-full md:w-80 shrink-0 md:border-r flex-col bg-background", chatOpen ? "hidden md:flex" : "flex")}>
        <div className="px-4 py-4 border-b shrink-0 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h1 className="text-base font-black flex items-center gap-2">
              <MessageSquare className="size-4 text-primary" /> Messages
            </h1>
            <div className="flex items-center gap-1.5">
              <span
                className={cn("flex items-center gap-1 text-[10px] font-medium", connected ? "text-emerald-600" : "text-muted-foreground")}
                title={connected ? "Messages arrive instantly" : "Reconnecting — new messages may be delayed"}
              >
                {connected ? <Wifi className="size-3.5" /> : <WifiOff className="size-3.5 animate-pulse" />}
                {connected ? "Live" : "Offline"}
              </span>
              <Button size="sm" className="h-8" onClick={() => setNewOpen(true)}>
                <Plus className="size-4 mr-1" /> New
              </Button>
            </div>
          </div>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
            <Input
              placeholder="Search conversations…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9 h-9 md:h-8 text-base md:text-sm"
            />
          </div>
          <div className="flex gap-1" role="tablist" aria-label="Show">
            {([["all", "All"], ["unread", "Unread"], ["groups", "Groups"]] as const).map(([k, label]) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={filter === k}
                onClick={() => setFilter(k)}
                className={cn(
                  "rounded-full px-3 py-1 text-xs font-medium transition-colors",
                  filter === k ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto">
          {convs === null ? (
            <div className="flex items-center justify-center py-12"><Loader2 className="size-6 animate-spin text-primary" /></div>
          ) : shown.length > 0 ? (
            <div className="divide-y">
              {shown.map((c) => (
                <ConversationRow key={c.id} conv={c} meId={me.id} isActive={c.id === activeId} onClick={() => setActiveId(c.id)} />
              ))}
            </div>
          ) : (
            <div className="flex flex-col items-center gap-3 py-16 px-4 text-center">
              <MessageSquare className="size-8 text-muted-foreground" />
              <div>
                <p className="text-sm font-semibold">{convs.length ? "Nothing here" : "No conversations yet"}</p>
                <p className="text-xs text-muted-foreground mt-1">Press New to send a message or a sign video</p>
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* ── Chat ──────────────────────────────────────────────────────── */}
      {chatOpen ? (
        <section className="flex-1 flex flex-col min-w-0 bg-background md:bg-transparent" aria-label="Conversation">
          <header className="flex items-center gap-3 px-3 md:px-5 py-3 border-b bg-background shrink-0">
            <Button size="icon" variant="ghost" className="md:hidden shrink-0" onClick={() => setActiveId(null)} aria-label="Back to conversations">
              <ArrowLeft className="size-5" />
            </Button>
            {detail ? (
              <>
                <button
                  type="button"
                  className="flex items-center gap-3 min-w-0 flex-1 text-left"
                  onClick={() => isGroup && setInfoOpen(true)}
                  disabled={!isGroup}
                >
                  <div className="relative shrink-0">
                    <ConvAvatar isGroup={isGroup} name={detail.title} avatarUrl={other?.avatarUrl ?? null} className="size-10" />
                    {other?.online && <span className="absolute bottom-0 right-0 size-3 rounded-full bg-emerald-500 ring-2 ring-background" />}
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-bold truncate">{detail.title}</p>
                    <p className="text-xs text-muted-foreground truncate">
                      {isGroup
                        ? `${detail.members.length} members${onlineCount ? ` · ${onlineCount} online` : ""} · tap for details`
                        : [roleName(other?.role), other?.online ? "Online now" : null].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                </button>
                {isGroup && (
                  <Button size="icon" variant="ghost" onClick={() => setInfoOpen(true)} aria-label="Group details" title="Group details">
                    <Info className="size-5" />
                  </Button>
                )}
              </>
            ) : (
              <div className="h-10 flex items-center"><Loader2 className="size-4 animate-spin text-muted-foreground" /></div>
            )}
          </header>

          {loadingDetail && messages.length === 0 ? (
            <div className="flex-1 flex items-center justify-center"><Loader2 className="size-6 animate-spin text-primary" /></div>
          ) : messages.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-3 text-center px-6">
              <div className="rounded-full bg-primary/10 p-4"><Video className="size-7 text-primary" /></div>
              <p className="text-sm font-semibold">Say hello</p>
              <p className="text-xs text-muted-foreground max-w-xs">
                Write a message, or press <span className="font-semibold">Sign video</span> to send one in BSL.
              </p>
            </div>
          ) : (
            <MessageThread
              messages={messages}
              members={detail?.members ?? []}
              meId={me.id}
              isGroup={isGroup}
              hasMore={!!detail?.hasMore}
              loadingOlder={loadingOlder}
              onLoadOlder={() => void loadOlder()}
              typing={typingList}
              onReply={setReplyTo}
              onReplyWithSign={(m) => { setReplyTo(m); setRecorderSignal((n) => n + 1) }}
              onDelete={(m) => void remove(m)}
              onRetry={retry}
              onDismiss={(m) => setMessages((prev) => prev.filter((x) => x.tempId !== m.tempId))}
            />
          )}

          {messages.length === 0 && typingList.length > 0 && (
            <p className="px-5 pb-2 text-xs text-muted-foreground">
              {typingList[0].name} is {typingList[0].state === "recording" ? "recording a sign video" : "typing"}…
            </p>
          )}

          <Composer
            conversationId={activeId}
            replyTo={replyTo}
            onCancelReply={() => setReplyTo(null)}
            onSend={handleSend}
            openRecorderSignal={recorderSignal}
            canImproveEnglish={me.role === "ADMIN" || me.role === "TUTOR"}
          />
        </section>
      ) : (
        <div className="hidden md:flex flex-1 flex-col items-center justify-center gap-4 text-center px-8">
          <div className="rounded-full bg-primary/10 p-6"><MessageSquare className="size-10 text-primary" /></div>
          <div>
            <p className="font-bold text-lg">Your messages</p>
            <p className="text-sm text-muted-foreground mt-1 max-w-sm">
              Chat with one person or a whole group — in writing, with a subject like an email, or in sign language with a video.
            </p>
          </div>
          <Button onClick={() => setNewOpen(true)}><Plus className="size-4 mr-1.5" /> New message</Button>
        </div>
      )}

      <NewConversationDialog
        open={newOpen}
        onClose={() => setNewOpen(false)}
        onCreated={(id) => { setNewOpen(false); setActiveId(id); void loadConvs() }}
      />
      {detail && isGroup && (
        <GroupInfoDialog
          key={detail.id}
          open={infoOpen}
          onClose={() => setInfoOpen(false)}
          conversation={detail}
          meId={me.id}
          onChanged={() => { void loadDetail(detail.id, { quiet: true }); void loadConvs() }}
          onLeft={() => { setInfoOpen(false); setActiveId(null); void loadConvs() }}
        />
      )}
    </div>
  )
}

function without<T>(all: Record<string, T>, key: string): Record<string, T> {
  if (!(key in all)) return all
  const next = { ...all }
  delete next[key]
  return next
}

function markDeleted(m: LocalMessage): LocalMessage {
  return { ...m, deleted: true, subject: null, body: "", content: "Message deleted", video: null, attachment: null, localVideoUrl: null }
}

function ConvAvatar({ isGroup, name, avatarUrl, className }: {
  isGroup: boolean; name: string; avatarUrl: string | null; className?: string
}) {
  return (
    <Avatar className={className}>
      {!isGroup && <AvatarImage src={avatarUrl ?? undefined} />}
      <AvatarFallback className="bg-primary/10 text-primary text-xs font-bold">
        {isGroup ? <Users className="size-4" /> : initials(name)}
      </AvatarFallback>
    </Avatar>
  )
}

const countLabel = (n: number) => (n > 99 ? "99+" : String(n))

function ConversationRow({ conv, meId, isActive, onClick }: {
  conv: ConversationSummary
  meId: string
  isActive: boolean
  onClick: () => void
}) {
  const unread = conv.unreadCount > 0
  const last = conv.lastMessage
  const who = !last ? "" : last.senderId === meId ? "You: " : conv.type === "GROUP" ? `${last.senderName.split(" ")[0]}: ` : ""
  return (
    <button
      onClick={onClick}
      className={cn(
        "w-full flex items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50",
        isActive && "bg-primary/5 border-l-4 border-l-primary",
      )}
      aria-current={isActive ? "true" : undefined}
    >
      <div className="relative shrink-0">
        <ConvAvatar isGroup={conv.type === "GROUP"} name={conv.title} avatarUrl={conv.other.avatarUrl} className="size-11" />
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center justify-between gap-1">
          <p className={cn("text-sm truncate", unread ? "font-bold" : "font-medium")}>{conv.title}</p>
          <span className={cn("text-[10px] shrink-0", unread ? "text-primary font-semibold" : "text-muted-foreground")}>
            {relativeTime(conv.lastMessageAt)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-1">
          <p className={cn("text-xs truncate", unread ? "text-foreground font-medium" : "text-muted-foreground")}>
            {last ? <>{who}{last.hasVideo && !last.content.startsWith("🎥") && "🎥 "}{last.content}</> : "No messages yet"}
          </p>
          {unread && (
            <Badge className="h-5 min-w-5 px-1.5 text-[10px] shrink-0 bg-red-600 text-white">{countLabel(conv.unreadCount)}</Badge>
          )}
        </div>
      </div>
    </button>
  )
}
