/**
 * Every recording in a test (and every sign video sent in a message) ends up
 * as a plain MP4 that any player can start.
 *
 * What the browsers hand us is not always that:
 *  - Chrome records MP4 as fragments (one `moof` after another) with no total
 *    length up front; Safari and some Chrome players sit on a black, buffering
 *    box instead of playing it.
 *  - Firefox records WebM, which the iPhone app (and older Safari) cannot play.
 *  - A phone's own camera app gives `.mov`, often HEVC, which Chrome on Windows
 *    cannot decode.
 *
 * So once a recording is saved on an answer (a student's, a teacher's feedback
 * on it, or feedback on a self-reflection), it is checked from its first bytes
 * and, where needed, rewritten with ffmpeg: H.264 + AAC, index at the front.
 * Video already in H.264 is copied, not re-encoded, so this is quick. The new
 * file sits next to the old one, keeping its recording time (the name a
 * download is saved under), and the answer is pointed at it. The original
 * stays until the folder is cleared with the rest of the course's recordings.
 *
 * A sweep over every stored recording runs from the cron route as a safety net
 * (and fixed the ones made before this existed); recordings found fine are
 * remembered for the life of the process, so each is only looked at once.
 *
 * Server-only: needs ffmpeg and ffprobe on the PATH (deploy/web.Dockerfile).
 */

import { spawn } from "child_process"
import { randomUUID } from "crypto"
import { mkdtemp, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import prisma from "@/lib/prisma"
import { deleteObject, downloadRange, downloadToFile, publicUrl, uploadFile } from "@/lib/s3"
import { ANSWER_VIDEO_PREFIX, keyOfUrl, parseAnswerVideoKey } from "@/lib/test-recordings"

// ─── Is it already playable? ──────────────────────────────────────────────────

const HEAD_BYTES = 64 * 1024
/** A normal `moov` is a few hundred KB; past this something is odd — rewrite it. */
const MAX_MOOV_BYTES = 8 * 1024 * 1024

type Box = { type: string; start: number; size: number; header: number }

/** Top-level boxes whose header lies within `buf` (the box itself may run past it). */
function topBoxes(buf: Buffer): Box[] {
  const out: Box[] = []
  let i = 0
  while (i + 8 <= buf.length) {
    let size = buf.readUInt32BE(i)
    const type = buf.toString("latin1", i + 4, i + 8)
    let header = 8
    if (size === 1) {
      if (i + 16 > buf.length) { out.push({ type, start: i, size: Infinity, header: 16 }); break }
      size = Number(buf.readBigUInt64BE(i + 8))
      header = 16
    } else if (size === 0) {
      size = Infinity // runs to the end of the file
    }
    if (size < header) break // not an MP4 box — garbage
    out.push({ type, start: i, size, header })
    if (!Number.isFinite(size)) break
    i += size
  }
  return out
}

/**
 * What is wrong with an MP4 by its `moov` and the box after it, or null when it
 * is the plain, front-indexed H.264 file every player handles.
 */
function mp4Problem(moov: Buffer, next: string | undefined): string | null {
  if (moov.includes("mvex", 0, "latin1") || next === "moof") return "fragmented"
  if (moov.includes("hvc1", 0, "latin1") || moov.includes("hev1", 0, "latin1")) return "hevc"
  if (!moov.includes("avc1", 0, "latin1") && !moov.includes("avc3", 0, "latin1")) return "not h264"
  return null
}

/** Why the recording at `key` needs rewriting, or null when it is fine. */
export async function videoProblem(key: string): Promise<string | null> {
  if (!/\.mp4$/i.test(key)) return "not mp4"
  const head = await downloadRange(key, 0, HEAD_BYTES - 1)
  if (head.length >= 4 && head.readUInt32BE(0) === 0x1a45dfa3) return "webm"
  const boxes = topBoxes(head)
  if (boxes[0]?.type !== "ftyp") return "not mp4"
  const moovAt = boxes.findIndex((b) => b.type === "moov")
  if (moovAt < 0) {
    // `mdat` (or anything else) before the index: the player has to fetch the
    // end of the file before it can start.
    return "index at end"
  }
  const moov = boxes[moovAt]
  if (!Number.isFinite(moov.size) || moov.size > MAX_MOOV_BYTES) return "odd index"
  const end = moov.start + moov.size
  let body: Buffer
  let next: string | undefined = boxes[moovAt + 1]?.type
  if (end <= head.length) {
    body = head.subarray(moov.start, end)
  } else {
    // The index runs past what we read: fetch it, and the next box's header.
    const more = await downloadRange(key, moov.start, end + 7)
    body = more.subarray(0, moov.size)
    next = more.length >= moov.size + 8 ? more.toString("latin1", moov.size + 4, moov.size + 8) : undefined
  }
  return mp4Problem(body, next)
}

// ─── Rewriting ────────────────────────────────────────────────────────────────

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] })
    let out = ""
    let err = ""
    p.stdout.on("data", (d) => { out += d })
    p.stderr.on("data", (d) => { err = (err + d).slice(-4000) })
    p.on("error", reject)
    p.on("close", (code) => code === 0 ? resolve(out) : reject(new Error(`${cmd} exited ${code}: ${err}`)))
  })
}

type Probe = { streams?: { index: number; codec_type?: string; codec_name?: string; pix_fmt?: string }[]; format?: { duration?: string } }

async function probe(path: string): Promise<Probe> {
  return JSON.parse(await run("ffprobe", ["-v", "error", "-show_entries", "stream=index,codec_type,codec_name,pix_fmt:format=duration", "-of", "json", path])) as Probe
}

/** Rewrites `input` to a plain MP4 at `output`, copying what can be copied. */
async function toPlainMp4(input: string, output: string): Promise<void> {
  const { streams = [] } = await probe(input)
  // A phone's .mov carries extra tracks (spatial audio, metadata) ffmpeg can't
  // read: take the first picture and the first sound it knows.
  const known = (s: { codec_name?: string }) => !!s.codec_name && s.codec_name !== "unknown" && s.codec_name !== "none"
  const video = streams.find((s) => s.codec_type === "video" && known(s))
  const audio = streams.find((s) => s.codec_type === "audio" && known(s))
  if (!video) throw new Error("no video stream")
  const copyVideo = video.codec_name === "h264" && (video.pix_fmt === "yuv420p" || video.pix_fmt === "yuvj420p")
  await run("ffmpeg", [
    "-v", "error", "-y", "-i", input,
    "-map", `0:${video.index}`, ...(audio ? ["-map", `0:${audio.index}`] : []),
    "-map_metadata", "-1",
    ...(copyVideo
      ? ["-c:v", "copy"]
      : ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2"]),
    ...(audio ? (audio.codec_name === "aac" ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", "128k"]) : []),
    "-movflags", "+faststart",
    output,
  ])
  const check = await probe(output)
  if (!check.streams?.some((s) => s.codec_type === "video") || !(Number(check.format?.duration) > 0)) {
    throw new Error("the rewritten file has no playable video")
  }
}

/**
 * Rewrites the recording at `url` when it needs it; returns the new file's URL,
 * or null when it was fine as it was.
 */
export async function plainMp4Url(url: string): Promise<string | null> {
  const key = keyOfUrl(url)
  if (!key) return null
  const parsed = parseAnswerVideoKey(key)
  // A sign video sent in a message: messages/{conversation}/{user}/{uuid}/{name}.
  const messageFolder = key.match(/^(messages\/[^/]+\/[^/]+)\/[^/]+\/([^/]+)$/)
  if (!parsed && !messageFolder) return null
  const problem = await videoProblem(key)
  if (!problem) return null

  const dir = await mkdtemp(join(tmpdir(), "answer-video-"))
  try {
    const input = join(dir, `in.${key.split(".").pop()}`)
    const output = join(dir, "out.mp4")
    await downloadToFile(key, input)
    await toPlainMp4(input, output)
    const newKey = parsed
      ? `${ANSWER_VIDEO_PREFIX}${parsed.lessonId}/${parsed.userId}/${parsed.recordedAt}-${randomUUID()}.mp4`
      : `${messageFolder![1]}/${randomUUID()}/${messageFolder![2].replace(/\.[^.]+$/, "")}.mp4`
    await uploadFile(newKey, output, "video/mp4")
    console.log(`[answer-video] ${key} (${problem}) → ${newKey}`)
    return publicUrl(newKey)
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

// ─── Which recordings, and pointing them at the new file ─────────────────────

type Slot = { url: string; swap: (to: string) => Promise<number> }

const MESSAGE_VIDEO_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

async function storedRecordings(): Promise<Slot[]> {
  const inFolder = { contains: `/${ANSWER_VIDEO_PREFIX}` }
  const [answers, feedback, reflections, messages] = await Promise.all([
    prisma.quizAttemptAnswer.findMany({ where: { videoUrl: inFolder }, select: { id: true, videoUrl: true } }),
    prisma.quizAttemptAnswer.findMany({ where: { feedbackVideoUrl: inFolder }, select: { id: true, feedbackVideoUrl: true } }),
    prisma.reflectionFeedback.findMany({ where: { videoUrl: inFolder }, select: { id: true, videoUrl: true } }),
    // Sign videos sent in messages — the recent ones; older ones were swept already.
    prisma.message.findMany({
      where: { videoUrl: { not: null }, deletedAt: null, createdAt: { gte: new Date(Date.now() - MESSAGE_VIDEO_WINDOW_MS) } },
      select: { id: true, videoUrl: true },
    }),
  ])
  // Each only if it still holds the old URL: a recording replaced or deleted
  // meanwhile is left as it now is.
  return [
    ...answers.map(({ id, videoUrl: url }) => ({
      url: url!,
      swap: async (to: string) => (await prisma.quizAttemptAnswer.updateMany({ where: { id, videoUrl: url }, data: { videoUrl: to } })).count,
    })),
    ...feedback.map(({ id, feedbackVideoUrl: url }) => ({
      url: url!,
      swap: async (to: string) => (await prisma.quizAttemptAnswer.updateMany({ where: { id, feedbackVideoUrl: url }, data: { feedbackVideoUrl: to } })).count,
    })),
    ...reflections.map(({ id, videoUrl: url }) => ({
      url: url!,
      swap: async (to: string) => (await prisma.reflectionFeedback.updateMany({ where: { id, videoUrl: url }, data: { videoUrl: to } })).count,
    })),
    ...messages.map(({ id, videoUrl: url }) => ({
      url: url!,
      swap: async (to: string) => (await prisma.message.updateMany({ where: { id, videoUrl: url, deletedAt: null }, data: { videoUrl: to } })).count,
    })),
  ]
}

/** URLs known to be plain MP4s (checked, or made here) — not looked at again. */
const fine = new Set<string>()
/** Failures by URL; one that keeps failing is given up on until the next restart. */
const failures = new Map<string, number>()
const MAX_TRIES = 3

let running: Promise<void> | null = null
let again = false

async function sweep(): Promise<void> {
  do {
    again = false
    for (const slot of await storedRecordings()) {
      if (fine.has(slot.url) || (failures.get(slot.url) ?? 0) >= MAX_TRIES) continue
      try {
        const to = await plainMp4Url(slot.url)
        if (!to) { fine.add(slot.url); continue }
        fine.add(to)
        if ((await slot.swap(to)) === 0) {
          // Replaced or deleted meanwhile: the copy is not wanted.
          console.log(`[answer-video] ${slot.url} changed meanwhile; left as it is`)
          const copy = keyOfUrl(to)
          if (copy) await deleteObject(copy).catch(() => {})
        }
      } catch (err) {
        failures.set(slot.url, (failures.get(slot.url) ?? 0) + 1)
        console.error("[answer-video] could not rewrite", slot.url, err)
      }
    }
  } while (again)
}

/**
 * Checks every stored test recording and rewrites the ones that need it, one
 * at a time, in the background. Called after a recording is saved and from
 * the cron; calls while a sweep runs make it go round once more. Never throws.
 */
export function fixAnswerVideosSoon(): void {
  if (running) { again = true; return }
  running = sweep()
    .catch((err) => console.error("[answer-video] sweep", err))
    .finally(() => { running = null })
}

/** The same sweep, awaited — for a one-off run from a script. */
export async function fixAnswerVideosNow(): Promise<void> {
  fixAnswerVideosSoon()
  await running
}

/** After a sign video is sent in a message: the same background sweep. */
export const fixMessageVideosSoon = fixAnswerVideosSoon
