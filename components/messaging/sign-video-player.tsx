"use client"

import { useEffect, useRef, useState } from "react"
import { Maximize2, Repeat } from "lucide-react"
import { ProtectedVideo } from "@/components/ui/protected-video"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import { clock } from "./chat-client"

// A sign video in a message. Signing is easier to follow slowed down and on
// repeat — fingerspelling especially — so speed and loop sit right under the
// picture, and the chosen speed is remembered for the next video.

const SPEEDS = [0.5, 0.75, 1] as const
const SPEED_PREF_KEY = "messages:sign-speed"

function readSpeed(): number {
  if (typeof window === "undefined") return 1
  try {
    const v = Number(localStorage.getItem(SPEED_PREF_KEY))
    return (SPEEDS as readonly number[]).includes(v) ? v : 1
  } catch {
    return 1
  }
}

export function SignVideoPlayer({ src, duration, senderName, className }: {
  src: string
  duration?: number | null
  senderName?: string
  className?: string
}) {
  // Bubbles are drawn after the thread loads in the browser, never on the server.
  const [speed, setSpeed] = useState(readSpeed)
  const [loop, setLoop] = useState(false)
  const [big, setBig] = useState(false)

  function choose(s: number) {
    setSpeed(s)
    try { localStorage.setItem(SPEED_PREF_KEY, String(s)) } catch { /* private mode */ }
  }

  const controls = (
    <div className="flex items-center gap-1 flex-wrap">
      <div className="inline-flex rounded-md border bg-background/80 overflow-hidden" role="group" aria-label="Playback speed">
        {SPEEDS.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => choose(s)}
            aria-pressed={speed === s}
            className={cn(
              "px-2 h-7 text-[11px] font-semibold transition-colors",
              speed === s ? "bg-primary text-primary-foreground" : "text-foreground hover:bg-muted",
            )}
            title={s === 1 ? "Normal speed" : `Slow down to ${s}×`}
          >
            {s}×
          </button>
        ))}
      </div>
      <button
        type="button"
        onClick={() => setLoop((l) => !l)}
        aria-pressed={loop}
        className={cn(
          "inline-flex items-center gap-1 h-7 px-2 rounded-md border text-[11px] font-semibold transition-colors",
          loop ? "bg-primary text-primary-foreground border-primary" : "bg-background/80 text-foreground hover:bg-muted",
        )}
        title="Play again and again"
      >
        <Repeat className="size-3" /> Loop
      </button>
    </div>
  )

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div className="relative">
        <Player src={src} speed={speed} loop={loop} className="w-full aspect-video rounded-lg bg-black" />
        <button
          type="button"
          onClick={() => setBig(true)}
          className="absolute top-1.5 right-1.5 rounded-md bg-black/60 p-1.5 text-white hover:bg-black/80"
          aria-label="Watch larger"
          title="Watch larger"
        >
          <Maximize2 className="size-3.5" />
        </button>
      </div>
      <div className="flex items-center justify-between gap-2">
        {controls}
        {duration ? <span className="text-[11px] opacity-70 tabular-nums">{clock(duration)}</span> : null}
      </div>

      <Dialog open={big} onOpenChange={setBig}>
        <DialogContent className="sm:max-w-5xl p-3">
          <DialogTitle className="text-sm">{senderName ? `Sign video from ${senderName}` : "Sign video"}</DialogTitle>
          {big && <Player src={src} speed={speed} loop={loop} autoPlay className="w-full max-h-[75dvh] rounded-lg bg-black" />}
          {controls}
        </DialogContent>
      </Dialog>
    </div>
  )
}

function Player({ src, speed, loop, autoPlay, className }: {
  src: string; speed: number; loop: boolean; autoPlay?: boolean; className?: string
}) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.playbackRate = speed
  }, [speed])
  return (
    <ProtectedVideo
      ref={ref}
      src={src}
      controls
      playsInline
      preload="metadata"
      loop={loop}
      autoPlay={autoPlay}
      // Restores the chosen speed when the source reloads (the gateway's URL expires).
      onLoadedMetadata={(e) => { e.currentTarget.playbackRate = speed }}
      className={cn("object-contain", className)}
    />
  )
}
