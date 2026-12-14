"use client"

import { Fragment, useEffect, useLayoutEffect, useRef } from "react"
import {
  AlertCircle, Check, CheckCheck, Download, FileText, Hand, Loader2, MoreHorizontal,
  Reply, RotateCcw, Trash2, Video, X,
} from "lucide-react"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"
import { mediaDownloadHref, mediaSrc } from "@/lib/protected-media"
import { formatBytes, type ChatMember, type ChatMessage, type TypingEvent } from "@/lib/messaging-shared"
import { SignVideoPlayer } from "./sign-video-player"
import { dayLabel, initials } from "./chat-client"
import type { OutgoingMessage } from "./composer"

export type LocalMessage = ChatMessage & {
  status: "sending" | "sent" | "failed"
  tempId?: string
  /** Kept to resend a failed message without uploading again. */
  payload?: OutgoingMessage
  /** The recording on this device, shown until the upload is the real one. */
  localVideoUrl?: string | null
}

export function MessageThread({
  messages, members, meId, isGroup, hasMore, loadingOlder, onLoadOlder,
  typing, onReply, onReplyWithSign, onDelete, onRetry, onDismiss,
}: {
  messages: LocalMessage[]
  members: ChatMember[]
  meId: string
  isGroup: boolean
  hasMore: boolean
  loadingOlder: boolean
  onLoadOlder: () => void
  typing: TypingEvent[]
  onReply: (m: ChatMessage) => void
  onReplyWithSign: (m: ChatMessage) => void
  onDelete: (m: ChatMessage) => void
  onRetry: (m: LocalMessage) => void
  onDismiss: (m: LocalMessage) => void
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const atBottomRef = useRef(true)
  const prevFirstId = useRef<string | null>(null)
  const prevHeight = useRef(0)

  // Stay pinned to the newest message unless the reader has scrolled up; when
  // older messages are added on top, keep the reader where they were.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const firstId = messages[0]?.id ?? null
    if (prevFirstId.current && firstId !== prevFirstId.current && prevHeight.current) {
      el.scrollTop += el.scrollHeight - prevHeight.current
    } else if (atBottomRef.current) {
      el.scrollTop = el.scrollHeight
    }
    prevFirstId.current = firstId
    prevHeight.current = el.scrollHeight
  }, [messages])

  useEffect(() => {
    const el = scrollRef.current
    if (el && atBottomRef.current) el.scrollTop = el.scrollHeight
  }, [typing.length])

  const lastMineId = [...messages].reverse().find((m) => m.senderId === meId && m.kind === "USER")?.id

  return (
    <div
      ref={scrollRef}
      onScroll={(e) => {
        const el = e.currentTarget
        atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
        prevHeight.current = el.scrollHeight
      }}
      className="flex-1 min-h-0 overflow-y-auto px-3 md:px-5 py-4"
    >
      {hasMore && (
        <div className="flex justify-center mb-3">
          <button
            type="button"
            onClick={onLoadOlder}
            disabled={loadingOlder}
            className="text-xs font-semibold text-primary hover:underline disabled:opacity-60 flex items-center gap-1"
          >
            {loadingOlder && <Loader2 className="size-3 animate-spin" />} Show earlier messages
          </button>
        </div>
      )}

      {/* role="log": screen readers (and braille displays) announce new messages. */}
      <div className="flex flex-col gap-3" role="log" aria-live="polite" aria-relevant="additions">
        {messages.map((msg, i) => {
          const prev = messages[i - 1]
          const newDay = !prev || new Date(prev.createdAt).toDateString() !== new Date(msg.createdAt).toDateString()
          const grouped = !newDay && prev && prev.senderId === msg.senderId && prev.kind === "USER" &&
            new Date(msg.createdAt).getTime() - new Date(prev.createdAt).getTime() < 5 * 60_000
          return (
            <Fragment key={msg.tempId ?? msg.id}>
              {newDay && (
                <div className="flex items-center gap-3 my-1" role="separator">
                  <span className="h-px flex-1 bg-border" />
                  <span className="text-[11px] font-semibold text-muted-foreground">{dayLabel(msg.createdAt)}</span>
                  <span className="h-px flex-1 bg-border" />
                </div>
              )}
              {msg.kind === "SYSTEM" ? (
                <p className="self-center text-center text-[11px] text-muted-foreground bg-muted rounded-full px-3 py-1 max-w-[90%]">
                  {msg.body}
                </p>
              ) : (
                <MessageBubble
                  message={msg}
                  isMine={msg.senderId === meId}
                  showSender={isGroup && msg.senderId !== meId && !grouped}
                  showAvatar={msg.senderId !== meId && !grouped}
                  seen={msg.id === lastMineId ? seenLabel(msg, members, meId, isGroup) : null}
                  members={members}
                  onReply={() => onReply(msg)}
                  onReplyWithSign={() => onReplyWithSign(msg)}
                  onDelete={() => onDelete(msg)}
                  onRetry={() => onRetry(msg)}
                  onDismiss={() => onDismiss(msg)}
                />
              )}
            </Fragment>
          )
        })}
      </div>

      {typing.length > 0 && <TypingIndicator typing={typing} />}
    </div>
  )
}

function readersOf(msg: ChatMessage, members: ChatMember[], meId: string) {
  return members.filter((m) => m.id !== meId && m.id !== msg.senderId && new Date(m.lastReadAt) >= new Date(msg.createdAt))
}

function seenLabel(msg: LocalMessage, members: ChatMember[], meId: string, isGroup: boolean): string | null {
  if (msg.status !== "sent") return null
  const readers = readersOf(msg, members, meId)
  if (readers.length === 0) return "Sent"
  if (!isGroup) return "Seen"
  const others = members.filter((m) => m.id !== meId).length
  if (readers.length === others) return "Seen by everyone"
  if (readers.length <= 2) return `Seen by ${readers.map((r) => r.name.split(" ")[0]).join(" and ")}`
  return `Seen by ${readers.length}`
}

function MessageBubble({
  message, isMine, showSender, showAvatar, seen, members, onReply, onReplyWithSign, onDelete, onRetry, onDismiss,
}: {
  message: LocalMessage
  isMine: boolean
  showSender: boolean
  showAvatar: boolean
  seen: string | null
  members: ChatMember[]
  onReply: () => void
  onReplyWithSign: () => void
  onDelete: () => void
  onRetry: () => void
  onDismiss: () => void
}) {
  const time = new Date(message.createdAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
  const failed = message.status === "failed"
  const sending = message.status === "sending"
  const readByAny = readersOf(message, members, message.senderId).length > 0
  const videoSrc = message.video?.url ?? message.localVideoUrl ?? null
  const hasMedia = !!videoSrc
  const isImage = message.attachment?.mime.startsWith("image/")

  return (
    <div className={cn("group flex items-end gap-2", isMine ? "flex-row-reverse" : "flex-row")}>
      <div className="size-8 shrink-0">
        {showAvatar && (
          <Avatar className="size-8">
            <AvatarImage src={message.sender.avatarUrl ?? undefined} />
            <AvatarFallback className="bg-primary/10 text-primary text-[10px] font-bold">
              {initials(message.sender.name)}
            </AvatarFallback>
          </Avatar>
        )}
      </div>

      <div className={cn("flex flex-col gap-0.5 min-w-0 max-w-[88%] md:max-w-[70%]", isMine ? "items-end" : "items-start")}>
        {showSender && <span className="text-[11px] font-semibold text-muted-foreground px-1">{message.sender.name}</span>}

        <div className={cn("flex items-center gap-1", isMine ? "flex-row-reverse" : "flex-row")}>
          <div
            className={cn(
              "rounded-2xl text-sm leading-relaxed max-w-full [overflow-wrap:anywhere] overflow-hidden",
              hasMedia ? "w-[min(22rem,70vw)]" : "",
              message.deleted
                ? "border border-dashed text-muted-foreground italic px-4 py-2"
                : isMine
                  ? failed ? "bg-rose-500 text-white rounded-br-sm" : "bg-primary text-primary-foreground rounded-br-sm"
                  : "bg-muted rounded-bl-sm",
              sending && "opacity-70",
            )}
          >
            {message.deleted ? (
              "Message deleted"
            ) : (
              <>
                {message.replyTo && (
                  <div className={cn(
                    "mx-2 mt-2 rounded-md border-l-4 px-2.5 py-1.5 text-xs",
                    isMine ? "border-primary-foreground/70 bg-primary-foreground/15" : "border-primary bg-background/70",
                  )}>
                    <p className="font-semibold">{message.replyTo.senderName}</p>
                    <p className="line-clamp-2 opacity-90">
                      {message.replyTo.hasVideo && <Video className="inline size-3 mr-1 -mt-0.5" />}
                      {message.replyTo.preview}
                    </p>
                  </div>
                )}

                {message.subject && (
                  <div className={cn("px-4 pt-2.5 pb-1.5 font-bold border-b", isMine ? "border-primary-foreground/25" : "border-border")}>
                    {message.subject}
                  </div>
                )}

                {videoSrc && (
                  <div className="p-1.5">
                    {message.video ? (
                      <SignVideoPlayer src={videoSrc} duration={message.video.duration} senderName={message.sender.name} />
                    ) : (
                      <div className="relative">
                        <video src={videoSrc} muted playsInline className="w-full aspect-video rounded-lg bg-black object-contain" />
                        <span className="absolute inset-0 flex items-center justify-center text-white text-xs font-semibold bg-black/40 rounded-lg">
                          <Loader2 className="size-4 animate-spin mr-1.5" /> Sending video…
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {message.body && (
                  <div className={cn("px-4 whitespace-pre-wrap", videoSrc || message.subject ? "pt-1 pb-2.5" : "py-2.5")}>
                    {message.body}
                  </div>
                )}

                {message.attachment && (
                  isImage && !sending ? (
                    <a href={mediaSrc(message.attachment.url)} target="_blank" rel="noreferrer" className="block p-1.5">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={mediaSrc(message.attachment.url)} alt={message.attachment.name} className="max-h-72 rounded-lg object-contain bg-background/40" />
                    </a>
                  ) : (
                    <a
                      href={sending ? undefined : mediaDownloadHref(message.attachment.url)}
                      className={cn(
                        "m-1.5 flex items-center gap-2 rounded-lg px-3 py-2 text-xs",
                        isMine ? "bg-primary-foreground/15 hover:bg-primary-foreground/25" : "bg-background/70 hover:bg-background",
                      )}
                    >
                      <FileText className="size-4 shrink-0" />
                      <span className="min-w-0 flex-1">
                        <span className="block font-semibold truncate">{message.attachment.name}</span>
                        <span className="opacity-75">{formatBytes(message.attachment.size)}</span>
                      </span>
                      {!sending && <Download className="size-4 shrink-0" />}
                    </a>
                  )
                )}
              </>
            )}
          </div>

          {/* Actions: always visible on touch screens, on hover elsewhere. */}
          {!message.deleted && message.status === "sent" && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="Message options"
                  className="shrink-0 rounded-full p-1 text-muted-foreground hover:bg-muted hover:text-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100"
                >
                  <MoreHorizontal className="size-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align={isMine ? "end" : "start"}>
                <DropdownMenuItem onSelect={onReply}>
                  <Reply className="size-4 mr-2" /> Reply
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={onReplyWithSign}>
                  <Hand className="size-4 mr-2" /> Reply with a sign video
                </DropdownMenuItem>
                {isMine && (
                  <DropdownMenuItem onSelect={onDelete} className="text-rose-600 focus:text-rose-600">
                    <Trash2 className="size-4 mr-2" /> Delete for everyone
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>

        <div className="flex items-center gap-1 px-1">
          <span className="text-[10px] text-muted-foreground">{time}</span>
          {isMine && !failed && !message.deleted && (
            sending
              ? <Loader2 className="size-3 animate-spin text-muted-foreground" />
              : readByAny
                ? <CheckCheck className="size-3 text-primary" aria-label="Seen" />
                : <Check className="size-3 text-muted-foreground" aria-label="Sent" />
          )}
          {seen && seen !== "Sent" && <span className="text-[10px] font-medium text-primary">{seen}</span>}
        </div>

        {isMine && failed && (
          <div className="flex items-center gap-1.5 px-1">
            <AlertCircle className="size-3 text-rose-500 shrink-0" />
            <span className="text-[10px] text-rose-500">Not sent</span>
            <button onClick={onRetry} className="text-[10px] text-primary hover:underline flex items-center gap-0.5">
              <RotateCcw className="size-2.5" /> Try again
            </button>
            <button onClick={onDismiss} className="text-[10px] text-muted-foreground hover:underline flex items-center gap-0.5">
              <X className="size-2.5" /> Remove
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

/** "Sam is typing…" / "Sam is recording a sign video…" — the visual stand-in for hearing someone about to speak. */
function TypingIndicator({ typing }: { typing: TypingEvent[] }) {
  const recording = typing.filter((t) => t.state === "recording")
  const writing = typing.filter((t) => t.state === "typing")
  const names = (list: TypingEvent[]) =>
    list.length === 1 ? list[0].name.split(" ")[0] : `${list.length} people`
  const lines = [
    recording.length ? `${names(recording)} ${recording.length === 1 ? "is" : "are"} recording a sign video` : null,
    writing.length ? `${names(writing)} ${writing.length === 1 ? "is" : "are"} typing` : null,
  ].filter(Boolean)
  return (
    <div className="mt-3 flex items-center gap-2 text-xs text-muted-foreground" aria-live="polite">
      <span className="inline-flex items-center gap-1 rounded-full bg-muted px-3 py-1.5">
        {recording.length ? <Video className="size-3.5 text-red-500 animate-pulse" /> : null}
        <span className="flex gap-0.5">
          <span className="size-1.5 rounded-full bg-muted-foreground/70 animate-bounce [animation-delay:-0.3s]" />
          <span className="size-1.5 rounded-full bg-muted-foreground/70 animate-bounce [animation-delay:-0.15s]" />
          <span className="size-1.5 rounded-full bg-muted-foreground/70 animate-bounce" />
        </span>
      </span>
      <span className="font-medium">{lines.join(" · ")}…</span>
    </div>
  )
}

