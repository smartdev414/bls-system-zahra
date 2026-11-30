"use client"

import { useEffect, useRef, useState } from "react"
import { Camera, Circle, Loader2, RotateCcw, Square, Upload } from "lucide-react"
import { Button } from "@/components/ui/button"
import { ProtectedVideo } from "@/components/ui/protected-video"
import { cn } from "@/lib/utils"
import { LOGO_MARK_SRC } from "@/components/layout/logo"
import { WATERMARK_CENTER_Y, WATERMARK_HEIGHT, WATERMARK_OPACITY } from "@/lib/lesson-video-canvas"

/** One sign takes seconds; recording stops by itself after this. */
const MAX_SECONDS = 30

/**
 * What the browser can record, best first. MP4 (H.264) first: the iPhone app
 * cannot play WebM, and the server only has to tidy an MP4 up
 * (lib/answer-video-format.ts) rather than re-encode it. Chrome/Edge record
 * MP4 since v126, Safari only does MP4; Firefox still falls back to WebM.
 */
function recordingType(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined
  return [
    "video/mp4;codecs=avc1",
    "video/mp4",
    "video/webm;codecs=vp9",
    "video/webm;codecs=vp8",
    "video/webm",
  ].find((t) => MediaRecorder.isTypeSupported(t))
}

/**
 * The camera with the TMS logos stamped on, as every recording on the site
 * has them: the white tile in the top-left corner (as on class recordings)
 * and the faint mark on the signer's chest (as on lesson videos). Drawn on a
 * 2D canvas, so it works without WebGL; the picture is not mirrored.
 */
function stampedStream(video: HTMLVideoElement, logo: HTMLImageElement): { stream: MediaStream; stop: () => void } {
  const canvas = document.createElement("canvas")
  canvas.width = video.videoWidth || 1280
  canvas.height = video.videoHeight || 720
  const ctx = canvas.getContext("2d")!
  const { width: w, height: h } = canvas
  const aspect = logo.naturalWidth && logo.naturalHeight ? logo.naturalWidth / logo.naturalHeight : 1.2
  // Corner tile: 72px high on a 1080p class recording, 16px in from the edges.
  const tile = Math.round(h * 0.067)
  const pad = Math.round(tile * 0.1)
  const inset = Math.round(h * 0.015)
  const markH = tile - pad * 2
  const markW = Math.round(markH * aspect)
  // Chest mark: the lesson recorder's geometry.
  const chestH = Math.round(h * WATERMARK_HEIGHT)
  const chestW = Math.round(chestH * aspect)
  let frame = 0
  const draw = () => {
    ctx.drawImage(video, 0, 0, w, h)
    if (logo.complete && logo.naturalWidth) {
      ctx.globalAlpha = WATERMARK_OPACITY
      ctx.drawImage(logo, Math.round((w - chestW) / 2), Math.round(h * WATERMARK_CENTER_Y - chestH / 2), chestW, chestH)
      ctx.globalAlpha = 0.95
      ctx.fillStyle = "#ffffff"
      ctx.beginPath()
      ctx.roundRect(inset, inset, markW + pad * 2, tile, Math.round(tile * 0.17))
      ctx.fill()
      ctx.globalAlpha = 1
      ctx.drawImage(logo, inset + pad, inset + pad, markW, markH)
    }
    frame = requestAnimationFrame(draw)
  }
  draw()
  const stream = canvas.captureStream(30)
  return { stream, stop: () => { cancelAnimationFrame(frame); stream.getTracks().forEach((t) => t.stop()) } }
}

/** Uploads a recording into the student's private folder for this test; resolves to its URL. */
async function uploadAnswerVideo(lessonId: string, file: Blob): Promise<string> {
  const res = await fetch(`/api/student/lessons/${lessonId}/quiz/recording`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ contentType: file.type || "video/webm", fileSize: file.size }),
  })
  const data = await res.json().catch(() => ({})) as { presignedUrl?: string; fileUrl?: string; contentType?: string; message?: string }
  if (!res.ok || !data.presignedUrl || !data.fileUrl) throw new Error(data.message ?? "Could not upload your video")
  const put = await fetch(data.presignedUrl, { method: "PUT", headers: { "Content-Type": data.contentType! }, body: file })
  if (!put.ok) throw new Error("Could not upload your video")
  return data.fileUrl
}

/**
 * The student films themselves signing the answer: camera on, record, stop,
 * and it is uploaded. They can watch it back and record it again as often as
 * they like before submitting. Where the browser cannot record (older phones)
 * the phone's own camera is offered instead.
 */
export function SignAnswerRecorder({
  lessonId, videoUrl, onChange, deadline, maxSeconds = MAX_SECONDS, timeUp = false, filmLabel = "Film yourself signing", upload,
}: {
  lessonId: string
  /** Where the recording goes, instead of the student's answer folder — e.g. a teacher's feedback. */
  upload?: (file: Blob) => Promise<string>
  /** The recording already made for this question, if any. */
  videoUrl?: string
  onChange: (videoUrl: string | undefined) => void
  /**
   * An assessment's answers run to minutes: recording stops by itself at this
   * time (ms since the epoch) instead of after half a minute, and cannot start
   * once it has passed.
   */
  deadline?: number
  /** A presentation runs to minutes: each recording stops by itself at this length. */
  maxSeconds?: number
  /** The deadline has passed (the parent keeps the clock): no new recording. */
  timeUp?: boolean
  filmLabel?: string
}) {
  const liveRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const logoRef = useRef<HTMLImageElement | null>(null)
  const stampRef = useRef<{ stop: () => void } | null>(null)
  const [state, setState] = useState<"idle" | "starting" | "ready" | "recording" | "uploading">("idle")
  const [seconds, setSeconds] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [canRecord] = useState(() =>
    typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && !!recordingType())

  function stopCamera() {
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
  }

  // The camera goes off when the student moves to another question.
  useEffect(() => () => {
    if (recorderRef.current?.state === "recording") recorderRef.current.onstop = null
    recorderRef.current?.stop()
    stampRef.current?.stop()
    stopCamera()
  }, [])

  useEffect(() => {
    if (state !== "recording") return
    const timer = setInterval(() => setSeconds((s) => s + 1), 1000)
    return () => clearInterval(timer)
  }, [state])

  useEffect(() => {
    if (state !== "recording") return
    if (deadline ? Date.now() >= deadline : seconds >= maxSeconds) recorderRef.current?.stop()
  }, [state, seconds, deadline, maxSeconds])

  async function startCamera() {
    if (!logoRef.current) {
      logoRef.current = new Image()
      logoRef.current.src = LOGO_MARK_SRC
    }
    setError(null)
    setState("starting")
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      })
      streamRef.current = stream
      setState("ready")
      // The video element is shown once ready; attach on the next frame.
      requestAnimationFrame(() => {
        if (liveRef.current) {
          liveRef.current.srcObject = stream
          void liveRef.current.play().catch(() => {})
        }
      })
    } catch {
      setState("idle")
      setError("Could not turn on your camera. Allow camera access in your browser and try again.")
    }
  }

  async function save(file: Blob) {
    setState("uploading")
    setError(null)
    try {
      onChange(await (upload ? upload(file) : uploadAnswerVideo(lessonId, file)))
      setState("idle")
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not upload your video")
      setState(streamRef.current ? "ready" : "idle")
      return
    }
    stopCamera()
  }

  function record() {
    const video = liveRef.current
    const type = recordingType()
    if (!streamRef.current || !video || !type) return
    const stamped = stampedStream(video, logoRef.current!)
    stampRef.current = stamped
    const chunks: Blob[] = []
    // Minutes of answers are kept smaller, so they upload on a home connection.
    const long = !!deadline || maxSeconds > MAX_SECONDS
    const recorder = new MediaRecorder(stamped.stream, { mimeType: type, videoBitsPerSecond: long ? 1_000_000 : 1_500_000 })
    recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data) }
    recorder.onstop = () => {
      stamped.stop()
      void save(new Blob(chunks, { type: type.split(";")[0] }))
    }
    recorderRef.current = recorder
    recorder.start(long ? 1000 : undefined)
    setSeconds(0)
    setState("recording")
  }

  // A recording made: watch it back, or record it again.
  if (videoUrl && state === "idle") {
    return (
      <div className="flex flex-col gap-2">
        <ProtectedVideo src={videoUrl} controls playsInline className="w-full max-h-72 rounded-xl border bg-black" />
        {timeUp ? null : canRecord ? (
          <Button type="button" variant="outline" size="sm" className="self-start" onClick={startCamera}>
            <RotateCcw className="size-4 mr-1.5" /> Record again
          </Button>
        ) : (
          <Button type="button" variant="outline" size="sm" className="self-start" asChild>
            <label className="cursor-pointer"><RotateCcw className="size-4 mr-1.5" /> Record again<PhoneCameraInput onFile={save} /></label>
          </Button>
        )}
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      </div>
    )
  }

  if (!canRecord) {
    return (
      <div className="flex flex-col gap-2">
        <Button type="button" className="self-start" asChild disabled={state === "uploading" || timeUp}>
          <label className="cursor-pointer">
            {state === "uploading"
              ? <><Loader2 className="size-4 mr-1.5 animate-spin" /> Uploading…</>
              : <><Upload className="size-4 mr-1.5" /> {filmLabel}</>}
            <PhoneCameraInput onFile={save} />
          </label>
        </Button>
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      </div>
    )
  }

  if (state === "idle" || state === "starting") {
    return (
      <div className="flex flex-col gap-2">
        <Button type="button" className="self-start" onClick={startCamera} disabled={state === "starting" || timeUp}>
          {state === "starting" ? <Loader2 className="size-4 mr-1.5 animate-spin" /> : <Camera className="size-4 mr-1.5" />}
          Turn on camera
        </Button>
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="relative">
        {/* Mirrored, like a mirror — the recording itself is not. */}
        <video ref={liveRef} muted playsInline className="w-full max-h-72 rounded-xl border bg-black -scale-x-100" />
        {state === "recording" && (
          <span className="absolute top-2 left-2 flex items-center gap-1.5 rounded-full bg-rose-600 px-2 py-0.5 text-xs font-semibold text-white">
            <Circle className="size-2 fill-current animate-pulse" /> {deadline ? clock(seconds) : maxSeconds > MAX_SECONDS ? `${clock(seconds)} / ${clock(maxSeconds)}` : `${seconds}s`}
          </span>
        )}
        {state === "uploading" && (
          <div className="absolute inset-0 flex items-center justify-center rounded-xl bg-black/50 text-sm font-medium text-white">
            <Loader2 className="size-5 mr-2 animate-spin" /> Saving your video…
          </div>
        )}
      </div>
      <div className="flex gap-2">
        {state === "recording" ? (
          <Button type="button" variant="destructive" onClick={() => recorderRef.current?.stop()}>
            <Square className="size-4 mr-1.5 fill-current" /> Stop
          </Button>
        ) : (
          <Button type="button" onClick={record} disabled={state === "uploading" || timeUp} className={cn(state === "uploading" && "opacity-50")}>
            <Circle className="size-4 mr-1.5 fill-rose-500 text-rose-500" /> Record
          </Button>
        )}
        {state === "ready" && (
          <Button type="button" variant="ghost" onClick={() => { stopCamera(); setState("idle") }}>Cancel</Button>
        )}
      </div>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </div>
  )
}

/** 75 → "1:15". */
function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

/** The phone's own camera, where the browser cannot record in the page. */
function PhoneCameraInput({ onFile }: { onFile: (file: File) => void }) {
  return (
    <input
      type="file"
      accept="video/*"
      capture="user"
      className="sr-only"
      onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = "" }}
    />
  )
}
