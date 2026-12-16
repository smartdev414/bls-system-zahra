import { NextRequest, NextResponse } from "next/server"
import { getSession } from "@/lib/auth"
import { uploadObject, publicUrl } from "@/lib/s3"
import { withAudit } from "@/lib/audit"
import { uniqueUploadKeyWithExt } from "@/lib/upload-filename"
import sharp from "sharp"

const MAX_SIZE = 10 * 1024 * 1024 // 10 MB input limit
const ALLOWED_INPUT = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"])

const UNREADABLE_IMAGE =
  "We couldn't read this photo. iPhone and Mac photos are often in HEIC format, which we can't use. " +
  "Please save it as a JPEG or PNG and try again."

async function handlePOST(req: NextRequest) {
  const session = await getSession()
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 })

  const contentType = req.headers.get("content-type") ?? ""
  if (!contentType.startsWith("multipart/form-data")) {
    return NextResponse.json({ message: "Expected multipart/form-data" }, { status: 400 })
  }

  const form = await req.formData()
  const file = form.get("file")

  if (!(file instanceof File)) {
    return NextResponse.json({ message: "Missing file field" }, { status: 400 })
  }

  if (!ALLOWED_INPUT.has(file.type)) {
    return NextResponse.json({ message: `Unsupported image type: ${file.type || "unknown"}` }, { status: 400 })
  }

  if (file.size > MAX_SIZE) {
    return NextResponse.json({ message: "Image too large (max 10 MB)" }, { status: 400 })
  }

  const inputBuffer = Buffer.from(await file.arrayBuffer())

  // Convert to WebP at quality 85. rotate() with no angle turns phone photos
  // the right way up from their EXIF orientation; metadata is then dropped
  // because withMetadata() is not called.
  let webpBuffer: Buffer
  try {
    webpBuffer = await sharp(inputBuffer).rotate().webp({ quality: 85 }).toBuffer()
  } catch (err) {
    // A file sharp cannot decode (most often HEIC/HEVC labelled as JPEG or
    // AVIF) is a problem with the upload, not a server fault.
    console.warn("[POST /api/upload/image] unreadable image:", file.name, file.type, file.size, err instanceof Error ? err.message : err)
    return NextResponse.json({ message: UNREADABLE_IMAGE }, { status: 400 })
  }

  // Keep the original basename (e.g. "homework-photo.webp") so the URL does
  // not end in a bare UUID. Content is still converted to WebP.
  // Other failures (S3) are thrown on to withAudit, which records the real
  // error in API Logs and the alert email.
  const key = uniqueUploadKeyWithExt(`images/${session.sub}`, file.name, "webp")
  await uploadObject(key, webpBuffer, "image/webp", { CacheControl: "public, max-age=31536000" })

  return NextResponse.json({
    fileUrl: publicUrl(key),
    fileName: file.name,
    assetType: "IMAGE",
  })
}

export const POST = withAudit(handlePOST)
