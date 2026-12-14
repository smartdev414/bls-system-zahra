"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { ChevronDown, FileText, Loader2, Mail, Paperclip, Reply, Send, Sparkles, Video, X } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  ATTACHMENT_TYPES, MAX_ATTACHMENT_BYTES, MAX_BODY_LENGTH, MAX_SUBJECT_LENGTH, formatBytes,
  type ChatMessage,
} from "@/lib/messaging-shared"
import { SignVideoRecorder, type SignTake } from "./sign-video-recorder"
import { clock, uploadToConversation, useCoarsePointer } from "./chat-client"

export type OutgoingMessage = {
  subject?: string
  content?: string
  videoUrl?: string
  videoDuration?: number
  attachment?: { url: string; name: string; mime: string; size: number }
  replyToId?: string
}

/** What the optimistic bubble shows while the message is on its way. */
export type OutgoingPreview = {
  subject: string | null
  body: string
  videoPreviewUrl: string | null
  videoDuration: number | null
  attachment: { name: string; mime: string; size: number } | null
  replyTo: ChatMessage["replyTo"]
}

type TypingState = "typing" | "recording" | "idle"

// "Improve English" (admins and tutors). "fix" only corrects; the others reword.
const AI_MODES = [
  { mode: "fix", label: "Fix English", hint: "Spelling and grammar only", done: "English corrected" },
  { mode: "natural", label: "Make it natural", hint: "Smooth, fluent wording", done: "Rewritten to sound natural" },
  { mode: "friendly", label: "Make it friendly", hint: "Warm and encouraging", done: "Rewritten in a friendly tone" },
  { mode: "professional", label: "Make it professional", hint: "Polished and courteous", done: "Rewritten in a professional tone" },
] as const
const TYPING_PING_MS = 3000

export function Composer({
  conversationId, replyTo, onCancelReply, onSend, openRecorderSignal, canImproveEnglish = false,
}: {
  conversationId: string
  replyTo: ChatMessage | null
  onCancelReply: () => void
  /** Resolves when the server has the message; rejects to keep the draft. */
  onSend: (payload: OutgoingMessage, preview: OutgoingPreview) => Promise<void>
  /** Bumped by "Reply with a sign" to open the recorder from outside. */
  openRecorderSignal: number
  /** Offer "Improve English" (admins and tutors). */
  canImproveEnglish?: boolean
}) {
  const coarse = useCoarsePointer()
  const [text, setText] = useState("")
  const [subjectOn, setSubjectOn] = useState(false)
  const [subject, setSubject] = useState("")
  const [video, setVideo] = useState<SignTake | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [recorderOpen, setRecorderOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [progress, setProgress] = useState(0)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const textRef = useRef<HTMLTextAreaElement>(null)

  // ── "is typing…" / "is recording…" for the other side ─────────────────────
  const lastPing = useRef<{ state: TypingState; at: number }>({ state: "idle", at: 0 })
  const ping = useCallback((state: TypingState) => {
    const now = Date.now()
    const last = lastPing.current
    if (state === last.state && (state === "idle" || now - last.at < TYPING_PING_MS)) return
    lastPing.current = { state, at: now }
    fetch(`/api/messages/conversations/${conversationId}/typing`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ state }),
      keepalive: true,
    }).catch(() => {})
  }, [conversationId])

  // Recording keeps pinging while the camera is filming.
  const recordingRef = useRef(false)
  const onRecorderActivity = useCallback((recording: boolean) => {
    recordingRef.current = recording
    ping(recording ? "recording" : "idle")
  }, [ping])
  useEffect(() => {
    const t = setInterval(() => { if (recordingRef.current) ping("recording") }, TYPING_PING_MS)
    return () => clearInterval(t)
  }, [ping])

  // Draft is per conversation: start clean when switching, and say "stopped".
  useEffect(() => {
    setText(""); setSubject(""); setSubjectOn(false); setFile(null)
    setVideo((v) => { if (v) URL.revokeObjectURL(v.url); return null })
    return () => ping("idle")
  }, [conversationId, ping])

  useEffect(() => {
    if (openRecorderSignal > 0) setRecorderOpen(true)
  }, [openRecorderSignal])

  useEffect(() => {
    if (replyTo) textRef.current?.focus()
  }, [replyTo])

  function onText(v: string) {
    setText(v)
    ping(v.trim() ? "typing" : "idle")
  }

  function pickFile(f: File | undefined) {
    if (!f) return
    if (!ATTACHMENT_TYPES.includes(f.type)) {
      toast.error("That file type isn't supported. Use images, PDF, Word, PowerPoint, Excel or text files.")
      return
    }
    if (f.size > MAX_ATTACHMENT_BYTES) {
      toast.error(`That file is too large (limit ${formatBytes(MAX_ATTACHMENT_BYTES)})`)
      return
    }
    setFile(f)
  }

  const canSend = !busy && (!!text.trim() || !!video || !!file)

  // ── Improve English: asked for, never automatic; the toast offers the way back.
  async function improve({ mode, done }: (typeof AI_MODES)[number]) {
    const before = { text, subject }
    const subj = subjectOn ? subject.trim() : ""
    if (busy || (!text.trim() && !subj)) return
    setBusy("Improving English")
    try {
      const res = await fetch("/api/messages/correct", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: text.trim(), subject: subj, mode }),
      })
      const body = await res.json().catch(() => null) as
        { message?: string; available?: boolean; failed?: boolean; text?: string | null; subject?: string | null } | null
      if (!res.ok) toast.error(body?.message ?? "Could not improve the English")
      else if (body?.available === false) toast.error("The AI writing help is not set up on this server")
      else if (body?.failed) toast.error("Could not improve the English just now — please try again")
      else if (!body?.text && !body?.subject) {
        toast.success(mode === "fix" ? "The English looks good — nothing to correct" : "Nothing to change")
      } else {
        if (body.text) setText(body.text)
        if (body.subject) setSubject(body.subject)
        toast.success(done, {
          action: { label: "Undo", onClick: () => { setText(before.text); setSubject(before.subject) } },
        })
      }
    } catch {
      toast.error("Could not improve the English just now — please try again")
    } finally {
      setBusy(null)
      textRef.current?.focus()
    }
  }

  async function send() {
    if (!canSend) return
    const body = text.trim()
    const subj = subjectOn ? subject.trim() : ""
    const payload: OutgoingMessage = { content: body, subject: subj || undefined, replyToId: replyTo?.id }
    try {
      if (video) {
        setBusy("Uploading sign video"); setProgress(0)
        const blob = video.blob.type ? video.blob : new Blob([video.blob], { type: video.mime })
        payload.videoUrl = await uploadToConversation(conversationId, blob, {
          kind: "video", fileName: "sign-video", onProgress: setProgress,
        })
        payload.videoDuration = video.duration
      }
      if (file) {
        setBusy("Uploading file"); setProgress(0)
        const url = await uploadToConversation(conversationId, file, {
          kind: "attachment", fileName: file.name, onProgress: setProgress,
        })
        payload.attachment = { url, name: file.name, mime: file.type, size: file.size }
      }
      setBusy("Sending")
      const preview: OutgoingPreview = {
        subject: subj || null,
        body,
        videoPreviewUrl: video?.url ?? null,
        videoDuration: video?.duration ?? null,
        attachment: file ? { name: file.name, mime: file.type, size: file.size } : null,
        replyTo: replyTo
          ? { id: replyTo.id, senderName: replyTo.sender.name, preview: replyTo.content, hasVideo: !!replyTo.video }
          : null,
      }
      // Clear straight away; the bubble shows "sending" and offers retry if it fails.
      setText(""); setSubject(""); setSubjectOn(false); setFile(null); setVideo(null)
      onCancelReply()
      ping("idle")
      await onSend(payload, preview).catch(() => {})
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not send")
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="px-3 md:px-5 py-3 border-t bg-background shrink-0 flex flex-col gap-2">
      {/* Replying to… */}
      {replyTo && (
        <div className="flex items-start gap-2 rounded-md border-l-4 border-primary bg-muted/60 px-3 py-2 text-xs">
          <Reply className="size-3.5 mt-0.5 text-primary shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="font-semibold">Replying to {replyTo.sender.name}</p>
            <p className="truncate text-muted-foreground">{replyTo.video ? "🎥 " : ""}{replyTo.content}</p>
          </div>
          <button type="button" onClick={onCancelReply} aria-label="Cancel reply" className="text-muted-foreground hover:text-foreground">
            <X className="size-4" />
          </button>
        </div>
      )}

      {/* Staged video / file */}
      {(video || file) && (
        <div className="flex flex-wrap gap-2">
          {video && (
            <div className="relative flex items-center gap-2 rounded-lg border bg-muted/40 p-1.5 pr-8">
              <video src={video.url} muted playsInline className="h-14 aspect-video rounded bg-black object-cover" />
              <div className="text-xs">
                <p className="font-semibold flex items-center gap-1"><Video className="size-3.5 text-primary" /> Sign video</p>
                <p className="text-muted-foreground">{video.duration ? clock(video.duration) : ""} {formatBytes(video.blob.size)}</p>
              </div>
              <button
                type="button" aria-label="Remove video" disabled={!!busy}
                onClick={() => { URL.revokeObjectURL(video.url); setVideo(null) }}
                className="absolute top-1 right-1 rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            </div>
          )}
          {file && (
            <div className="relative flex items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2 pr-8 text-xs max-w-xs">
              <FileText className="size-4 text-primary shrink-0" />
              <div className="min-w-0">
                <p className="font-semibold truncate">{file.name}</p>
                <p className="text-muted-foreground">{formatBytes(file.size)}</p>
              </div>
              <button
                type="button" aria-label="Remove file" disabled={!!busy}
                onClick={() => setFile(null)}
                className="absolute top-1 right-1 rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Subject line (email-style) */}
      {subjectOn && (
        <Input
          value={subject}
          onChange={(e) => setSubject(e.target.value.slice(0, MAX_SUBJECT_LENGTH))}
          placeholder="Subject"
          aria-label="Subject"
          className="font-semibold"
          autoFocus
        />
      )}

      <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); void send() }}>
        <Textarea
          ref={textRef}
          value={text}
          onChange={(e) => onText(e.target.value.slice(0, MAX_BODY_LENGTH))}
          onKeyDown={(e) => {
            // Desktop: Enter sends, Shift+Enter is a new line. Phones: Enter is a new line.
            if (e.key === "Enter" && !e.shiftKey && !coarse) { e.preventDefault(); void send() }
          }}
          onBlur={() => ping("idle")}
          placeholder={video ? "Add a written message (optional)…" : "Write a message…"}
          aria-label="Message"
          readOnly={busy === "Improving English"}
          rows={1}
          className="flex-1 min-h-10 max-h-40 resize-none text-base md:text-sm"
        />
        <Button type="submit" disabled={!canSend} className="h-10 shrink-0">
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
          <span className="ml-1.5 hidden sm:inline">Send</span>
        </Button>
      </form>

      {/* Tools — labelled, not icon-only */}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          type="button" size="sm" variant={video ? "secondary" : "outline"} className="h-8"
          onClick={() => setRecorderOpen(true)} disabled={!!busy}
        >
          <Video className="size-4 mr-1.5 text-primary" /> {video ? "Re-record sign" : "Sign video"}
        </Button>
        <Button
          type="button" size="sm" variant="outline" className="h-8"
          onClick={() => fileInputRef.current?.click()} disabled={!!busy}
        >
          <Paperclip className="size-4 mr-1.5" /> File
        </Button>
        <Button
          type="button" size="sm" variant={subjectOn ? "secondary" : "outline"} className="h-8"
          onClick={() => { setSubjectOn((s) => !s); if (subjectOn) setSubject("") }}
          aria-pressed={subjectOn}
          disabled={!!busy}
        >
          <Mail className="size-4 mr-1.5" /> Subject
        </Button>
        {canImproveEnglish && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button" size="sm" variant="outline" className="h-8 text-primary"
                disabled={!!busy || (!text.trim() && !(subjectOn && subject.trim()))}
                title="Correct or reword your message with AI before sending"
              >
                <Sparkles className="size-4 mr-1.5" /> Improve English <ChevronDown className="size-3 ml-1" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-56">
              {AI_MODES.map((m, i) => (
                <div key={m.mode}>
                  {/* The first only corrects; everything below it rewords. */}
                  {i === 1 && <DropdownMenuSeparator />}
                  <DropdownMenuItem onSelect={() => void improve(m)} className="flex-col items-start gap-0">
                    <span className="font-medium">{m.label}</span>
                    <span className="text-xs text-muted-foreground">{m.hint}</span>
                  </DropdownMenuItem>
                </div>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {busy && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground ml-auto" aria-live="polite">
            <span>{busy}{busy.startsWith("Uploading") ? ` ${Math.round(progress * 100)}%` : "…"}</span>
            {busy.startsWith("Uploading") && (
              <span className="w-24 h-1.5 rounded-full bg-muted overflow-hidden">
                <span className="block h-full bg-primary transition-all" style={{ width: `${Math.round(progress * 100)}%` }} />
              </span>
            )}
          </div>
        )}
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept={ATTACHMENT_TYPES.join(",")}
        className="hidden"
        onChange={(e) => { pickFile(e.target.files?.[0]); e.target.value = "" }}
      />

      <SignVideoRecorder
        open={recorderOpen}
        onClose={() => setRecorderOpen(false)}
        onActivity={onRecorderActivity}
        title={replyTo ? `Reply to ${replyTo.sender.name} in sign` : "Record a sign video"}
        onDone={(take) => {
          setVideo((old) => { if (old) URL.revokeObjectURL(old.url); return take })
          setRecorderOpen(false)
        }}
      />
    </div>
  )
}

