"use client"

import { useEffect, useRef, useState } from "react"
import {
  Camera, Circle, FlipHorizontal2, Loader2, Pause, Play, RotateCcw, Square, Upload, Volume2, VolumeX,
} from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import { MAX_VIDEO_BYTES, MAX_VIDEO_SECONDS, formatBytes } from "@/lib/messaging-shared"
import { clock } from "./chat-client"

// Film a sign-language message in the browser, or pick a video already on the
// device. Built for signers:
//
//  • Silent by default — the microphone is only opened if "Include sound" is on.
//  • A large 3-2-1 countdown, so hands are in place before recording starts
//    (there is no beep to listen for).
//  • A red frame and a running clock while recording, visible from across the
//    room; it can be paused, and the take is watched back before it is sent.
//  • The picture is not mirrored, so what you see is what they will see.

export type SignTake = { blob: Blob; url: string; duration: number; mime: string }

const COUNTDOWN_FROM = 3
const SOUND_PREF_KEY = "messages:sign-sound"

/** What the browser can record, best first: MP4 plays everywhere, the iPhone app can't play WebM. */
function recordingType(withSound: boolean): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined
  const types = withSound
    ? ["video/mp4;codecs=avc1,mp4a.40.2", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"]
    : ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"]
  return types.find((t) => MediaRecorder.isTypeSupported(t))
}

function readSoundPref(): boolean {
  try { return localStorage.getItem(SOUND_PREF_KEY) === "1" } catch { return false }
}

/** Length of a picked file, from its metadata (0 when the browser can't tell). */
function durationOf(url: string): Promise<number> {
  return new Promise((resolve) => {
    const v = document.createElement("video")
    v.preload = "metadata"
    v.onloadedmetadata = () => resolve(Number.isFinite(v.duration) ? v.duration : 0)
    v.onerror = () => resolve(0)
    v.src = url
  })
}

export function SignVideoRecorder({
  open, onClose, onDone, onActivity, title = "Record a sign video",
}: {
  open: boolean
  onClose: () => void
  onDone: (take: SignTake) => void
  /** Called while filming, so the other side can see "recording a sign video…". */
  onActivity?: (recording: boolean) => void
  title?: string
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-2xl max-h-[95dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Camera className="size-4 text-primary" /> {title}
          </DialogTitle>
          <DialogDescription>
            Sign to the camera. You&apos;ll watch it back before it&apos;s sent.
          </DialogDescription>
        </DialogHeader>
        {open && <RecorderBody onDone={onDone} onActivity={onActivity} />}
      </DialogContent>
    </Dialog>
  )
}

function RecorderBody({ onDone, onActivity }: {
  onDone: (take: SignTake) => void
  onActivity?: (recording: boolean) => void
}) {
  const liveRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const fileInputRef = useRef<HTMLInputElement>(null)
  const elapsedRef = useRef(0)

  const [facing, setFacing] = useState<"user" | "environment">("user")
  const [withSound, setWithSound] = useState(readSoundPref)
  const [cameraReady, setCameraReady] = useState(false)
  const [cameraError, setCameraError] = useState<string | null>(null)
  const [phase, setPhase] = useState<"live" | "countdown" | "recording" | "paused" | "review">("live")
  const [count, setCount] = useState(COUNTDOWN_FROM)
  const [elapsed, setElapsed] = useState(0)
  const [take, setTake] = useState<SignTake | null>(null)
  const takeRef = useRef<SignTake | null>(null)
  takeRef.current = take

  const canRecord = typeof window !== "undefined" && !!navigator.mediaDevices?.getUserMedia && !!recordingType(false)
  const filming = phase === "countdown" || phase === "recording" || phase === "paused"

  // Camera on while there is something to film.
  useEffect(() => {
    if (phase === "review" || !canRecord) return
    let cancelled = false
    setCameraReady(false)
    setCameraError(null)
    navigator.mediaDevices
      .getUserMedia({
        // 720p: fingers are unreadable at the browser's default 640×480.
        video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
        audio: withSound,
      })
      .then((stream) => {
        if (cancelled) return stream.getTracks().forEach((t) => t.stop())
        streamRef.current = stream
        if (liveRef.current) {
          liveRef.current.srcObject = stream
          liveRef.current.play().catch(() => {})
        }
        setCameraReady(true)
      })
      .catch(() => {
        if (!cancelled) setCameraError(withSound
          ? "We couldn't open your camera and microphone. Allow access in your browser, or upload a video instead."
          : "We couldn't open your camera. Allow camera access in your browser, or upload a video instead.")
      })
    return () => {
      cancelled = true
      streamRef.current?.getTracks().forEach((t) => t.stop())
      streamRef.current = null
    }
    // Restart the camera only when what it films changes, not on every phase.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facing, withSound, phase === "review", canRecord])

  // Tell the conversation someone is filming.
  useEffect(() => {
    onActivity?.(filming)
  }, [filming, onActivity])
  useEffect(() => () => onActivity?.(false), [onActivity])

  // Countdown → recording.
  useEffect(() => {
    if (phase !== "countdown") return
    if (count === 0) { beginRecording(); return }
    const t = setTimeout(() => setCount((c) => c - 1), 1000)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, count])

  // Recording clock; stops by itself at the limit.
  useEffect(() => {
    if (phase !== "recording") return
    const t = setInterval(() => {
      elapsedRef.current += 1
      setElapsed(elapsedRef.current)
      if (elapsedRef.current >= MAX_VIDEO_SECONDS) stopRecording()
    }, 1000)
    return () => clearInterval(t)
  }, [phase])

  // Free the preview when leaving.
  useEffect(() => () => {
    const rec = recorderRef.current
    if (rec && rec.state !== "inactive") rec.stop()
    if (takeRef.current) URL.revokeObjectURL(takeRef.current.url)
  }, [])

  function startCountdown() {
    setCount(COUNTDOWN_FROM)
    setPhase("countdown")
  }

  function beginRecording() {
    const stream = streamRef.current
    const mime = recordingType(withSound)
    if (!stream || !mime) { setPhase("live"); return }
    chunksRef.current = []
    elapsedRef.current = 0
    setElapsed(0)
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 2_500_000 })
    rec.ondataavailable = (e) => { if (e.data.size) chunksRef.current.push(e.data) }
    rec.onstop = () => {
      const type = mime.split(";")[0]
      const blob = new Blob(chunksRef.current, { type })
      if (blob.size === 0) { setPhase("live"); return }
      setTake({ blob, url: URL.createObjectURL(blob), duration: elapsedRef.current, mime: type })
      setPhase("review")
    }
    rec.start(1000)
    recorderRef.current = rec
    setPhase("recording")
  }

  function stopRecording() {
    const rec = recorderRef.current
    if (rec && rec.state !== "inactive") rec.stop()
  }

  function togglePause() {
    const rec = recorderRef.current
    if (!rec) return
    if (rec.state === "recording") { rec.pause(); setPhase("paused") }
    else if (rec.state === "paused") { rec.resume(); setPhase("recording") }
  }

  function again() {
    if (take) URL.revokeObjectURL(take.url)
    setTake(null)
    setElapsed(0)
    setPhase("live")
  }

  function setSound(on: boolean) {
    setWithSound(on)
    try { localStorage.setItem(SOUND_PREF_KEY, on ? "1" : "0") } catch { /* private mode */ }
  }

  async function pickFile(file: File | undefined) {
    if (!file) return
    if (!file.type.startsWith("video/")) { toast.error("Please choose a video file"); return }
    if (file.size > MAX_VIDEO_BYTES) { toast.error(`That video is too large (limit ${formatBytes(MAX_VIDEO_BYTES)})`); return }
    const url = URL.createObjectURL(file)
    const duration = await durationOf(url)
    if (duration > MAX_VIDEO_SECONDS + 5) {
      URL.revokeObjectURL(url)
      toast.error(`Sign videos can be up to ${MAX_VIDEO_SECONDS / 60} minutes long`)
      return
    }
    if (take) URL.revokeObjectURL(take.url)
    // Phones label .mov as video/quicktime; some leave the type empty.
    setTake({ blob: file, url, duration: Math.round(duration), mime: file.type || "video/mp4" })
    setPhase("review")
  }

  return (
    <div className="flex flex-col gap-3">
      {/* Picture */}
      <div
        className={cn(
          "relative w-full aspect-video rounded-lg overflow-hidden bg-black",
          (phase === "recording") && "ring-4 ring-red-500",
          phase === "paused" && "ring-4 ring-amber-400",
        )}
      >
        {phase === "review" && take ? (
          <video
            key={take.url}
            src={take.url}
            controls
            autoPlay
            playsInline
            className="size-full object-contain"
          />
        ) : canRecord && !cameraError ? (
          <>
            <video ref={liveRef} muted playsInline className="size-full object-contain" />
            {!cameraReady && (
              <div className="absolute inset-0 flex items-center justify-center text-white/80 gap-2">
                <Loader2 className="size-5 animate-spin" /> Opening camera…
              </div>
            )}
          </>
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center text-white/90">
            <Camera className="size-8" />
            <p className="text-sm max-w-sm">
              {cameraError ?? "This browser can't record video. You can upload a video you filmed instead."}
            </p>
          </div>
        )}

        {phase === "countdown" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/40" aria-live="assertive">
            <span key={count} className="text-white font-black text-8xl drop-shadow-lg animate-in zoom-in duration-300">
              {count || "Go"}
            </span>
            <span className="text-white/90 text-sm mt-2 font-medium">Get ready to sign</span>
          </div>
        )}

        {(phase === "recording" || phase === "paused") && (
          <div className="absolute top-3 left-3 flex items-center gap-2 rounded-full bg-black/70 px-3 py-1.5 text-white text-sm font-bold">
            {phase === "recording"
              ? <span className="size-2.5 rounded-full bg-red-500 animate-pulse" />
              : <Pause className="size-3.5 text-amber-300" />}
            {phase === "recording" ? "REC" : "Paused"} {clock(elapsed)}
            <span className="font-normal text-white/70">/ {clock(MAX_VIDEO_SECONDS)}</span>
          </div>
        )}
      </div>

      {/* Settings (before filming) */}
      {phase === "live" && canRecord && !cameraError && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Button
            type="button" variant={withSound ? "secondary" : "outline"} size="sm" className="h-8"
            onClick={() => setSound(!withSound)}
            aria-pressed={withSound}
          >
            {withSound ? <Volume2 className="size-3.5 mr-1.5" /> : <VolumeX className="size-3.5 mr-1.5" />}
            {withSound ? "Sound on" : "No sound"}
          </Button>
          <Button
            type="button" variant="outline" size="sm" className="h-8"
            onClick={() => setFacing((f) => (f === "user" ? "environment" : "user"))}
          >
            <FlipHorizontal2 className="size-3.5 mr-1.5" /> Switch camera
          </Button>
          <span className="text-muted-foreground">Up to {MAX_VIDEO_SECONDS / 60} minutes.</span>
        </div>
      )}

      {/* Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          {phase === "live" && (
            <>
              {canRecord && !cameraError && (
                <Button type="button" size="lg" onClick={startCountdown} disabled={!cameraReady} className="bg-red-600 hover:bg-red-700 text-white">
                  <Circle className="size-4 mr-2 fill-current" /> Start recording
                </Button>
              )}
              <Button type="button" size="lg" variant="outline" onClick={() => fileInputRef.current?.click()}>
                <Upload className="size-4 mr-2" /> Upload a video
              </Button>
            </>
          )}
          {phase === "countdown" && (
            <Button type="button" size="lg" variant="outline" onClick={() => setPhase("live")}>Cancel</Button>
          )}
          {(phase === "recording" || phase === "paused") && (
            <>
              <Button type="button" size="lg" onClick={stopRecording}>
                <Square className="size-4 mr-2 fill-current" /> Stop
              </Button>
              <Button type="button" size="lg" variant="outline" onClick={togglePause}>
                {phase === "paused"
                  ? <><Play className="size-4 mr-2" /> Carry on</>
                  : <><Pause className="size-4 mr-2" /> Pause</>}
              </Button>
            </>
          )}
          {phase === "review" && take && (
            <>
              <Button
                type="button" size="lg"
                // The composer owns the preview from here; don't let unmount revoke it.
                onClick={() => { takeRef.current = null; setTake(null); onDone(take) }}
              >
                Use this video
              </Button>
              <Button type="button" size="lg" variant="outline" onClick={again}>
                <RotateCcw className="size-4 mr-2" /> Record again
              </Button>
            </>
          )}
        </div>
        {phase === "review" && take && (
          <span className="text-xs text-muted-foreground">
            {take.duration ? clock(take.duration) : ""} {formatBytes(take.blob.size) && `· ${formatBytes(take.blob.size)}`}
          </span>
        )}
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="video/mp4,video/webm,video/quicktime,video/*"
        className="hidden"
        onChange={(e) => { void pickFile(e.target.files?.[0]); e.target.value = "" }}
      />
    </div>
  )
}
