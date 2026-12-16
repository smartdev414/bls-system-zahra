// Extra practice material for students, kept in folders: exam samples,
// YouTube videos, slides to read. Admins add it on /admin/student-resources,
// students open it on /student/resources. Shared by the API and both screens.

import { parseVideoLink, videoLinkUrl, VIDEO_LINK_MIME } from "@/lib/video-link"
import type { CourseLevel } from "@/lib/levels"

export type StudentResourceFolder = "EXAM_SAMPLES" | "VIDEO_LESSONS" | "SLIDES" | "PRACTICE" | "LINKS" | "EVENTS"

/** In the order the folders are shown. */
export const STUDENT_RESOURCE_FOLDERS: readonly StudentResourceFolder[] =
  ["VIDEO_LESSONS", "EXAM_SAMPLES", "SLIDES", "PRACTICE", "LINKS", "EVENTS"]

export const FOLDER_INFO: Record<StudentResourceFolder, { label: string; blurb: string }> = {
  VIDEO_LESSONS: { label: "Video lessons", blurb: "Watch and practise along" },
  EXAM_SAMPLES:  { label: "Exam samples",  blurb: "See what the exam looks like" },
  SLIDES:        { label: "Slides & reading", blurb: "Slides and notes to read" },
  PRACTICE:      { label: "Practice",      blurb: "Worksheets and exercises" },
  LINKS:         { label: "Useful links",  blurb: "Websites worth a visit" },
  EVENTS:        { label: "Events",        blurb: "Deaf events and meet-ups" },
}

export function isStudentResourceFolder(value: unknown): value is StudentResourceFolder {
  return STUDENT_RESOURCE_FOLDERS.includes(value as StudentResourceFolder)
}

/** A further file kept with a resource, e.g. the answers to an exam video. */
export type StudentResourceAttachment = {
  url: string
  /** What students see it called, e.g. "Answers". */
  title: string
  fileName: string | null
  fileSize: number | null
  mimeType: string | null
}

/** Most extra files one resource can hold. */
export const MAX_RESOURCE_ATTACHMENTS = 10

/** The attachments column as stored, cleaned up; anything malformed is dropped. */
export function readAttachments(value: unknown): StudentResourceAttachment[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((a): StudentResourceAttachment[] => {
    if (!a || typeof a !== "object") return []
    const r = a as Record<string, unknown>
    if (typeof r.url !== "string") return []
    let url: URL
    try { url = new URL(r.url) } catch { return [] }
    if (url.protocol !== "https:") return []
    const fileName = typeof r.fileName === "string" ? r.fileName.slice(0, 300) : null
    const title = (typeof r.title === "string" ? r.title.trim().slice(0, 200) : "")
      || fileName?.replace(/\.[^.]+$/, "") || "File"
    return [{
      url: url.toString(),
      title,
      fileName,
      fileSize: typeof r.fileSize === "number" && Number.isFinite(r.fileSize) ? Math.round(r.fileSize) : null,
      mimeType: typeof r.mimeType === "string" ? r.mimeType.slice(0, 200) : null,
    }]
  }).slice(0, MAX_RESOURCE_ATTACHMENTS)
}

/** One item as the API returns it. */
export type StudentResourceItem = {
  id: string
  folder: StudentResourceFolder
  title: string
  description: string | null
  url: string
  isLink: boolean
  fileName: string | null
  fileSize: number | null
  mimeType: string | null
  attachments: StudentResourceAttachment[]
  level: CourseLevel | null
  createdAt: string
}

/**
 * A pasted web address, ready to store: YouTube and Vimeo in the one form the
 * players recognise, anything else as a plain https page. Null if it isn't a
 * web address at all.
 */
export function normalizeResourceLink(raw: string): { url: string; mimeType: string | null } | null {
  const video = parseVideoLink(raw)
  if (video) return { url: videoLinkUrl(video), mimeType: VIDEO_LINK_MIME[video.provider] }
  let url: URL
  try {
    url = new URL(/^[a-z]+:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`)
  } catch {
    return null
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null
  if (!url.hostname.includes(".")) return null
  return { url: url.toString(), mimeType: null }
}

/** YouTube's still for a video link, for the card picture. */
export function youtubeThumbnail(url: string): string | null {
  const link = parseVideoLink(url)
  return link?.provider === "youtube" ? `https://i.ytimg.com/vi/${link.id}/hqdefault.jpg` : null
}
