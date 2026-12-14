"use client"

import { useSyncExternalStore } from "react"

/** Puts a sign video or a file into the conversation's private folder; resolves to its stored URL. */
export async function uploadToConversation(
  conversationId: string,
  file: Blob,
  opts: { kind: "video" | "attachment"; fileName: string; onProgress?: (fraction: number) => void },
): Promise<string> {
  const res = await fetch(`/api/messages/conversations/${conversationId}/upload`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: opts.kind, fileName: opts.fileName, contentType: file.type, fileSize: file.size }),
  })
  const data = await res.json().catch(() => ({})) as {
    presignedUrl?: string; fileUrl?: string; contentType?: string; message?: string
  }
  if (!res.ok || !data.presignedUrl || !data.fileUrl) throw new Error(data.message ?? "Could not upload")

  // XHR rather than fetch: fetch can't report upload progress, and a few
  // minutes of signing on a slow connection needs a visible bar.
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open("PUT", data.presignedUrl!)
    xhr.setRequestHeader("Content-Type", data.contentType!)
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) opts.onProgress?.(e.loaded / e.total) }
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error("Upload failed")))
    xhr.onerror = () => reject(new Error("Upload failed — check your connection"))
    xhr.send(file)
  })
  return data.fileUrl
}

/** Phones and tablets: Enter makes a new line there, and a Send button sends. */
const COARSE = "(pointer: coarse)"
export function useCoarsePointer(): boolean {
  return useSyncExternalStore(
    (on) => {
      const mq = window.matchMedia(COARSE)
      mq.addEventListener("change", on)
      return () => mq.removeEventListener("change", on)
    },
    () => window.matchMedia(COARSE).matches,
    () => false,
  )
}

export function initials(name: string) {
  return name.split(" ").filter(Boolean).map((n) => n[0]).join("").toUpperCase().slice(0, 2) || "?"
}

export function relativeTime(iso: string) {
  const diff = Date.now() - new Date(iso).getTime()
  const m = Math.floor(diff / 60000)
  if (m < 1) return "now"
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h`
  const d = Math.floor(h / 24)
  if (d < 7) return `${d}d`
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" })
}

export function clock(seconds: number) {
  const s = Math.max(0, Math.round(seconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`
}

export function dayLabel(iso: string): string {
  const d = new Date(iso)
  const today = new Date()
  const yesterday = new Date()
  yesterday.setDate(today.getDate() - 1)
  if (d.toDateString() === today.toDateString()) return "Today"
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday"
  return d.toLocaleDateString("en-GB", {
    weekday: "long", day: "numeric", month: "long",
    ...(d.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}),
  })
}
