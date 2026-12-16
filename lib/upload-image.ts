// Client-side helper: send one image to /api/upload/image (converted to WebP
// on the server).
//
// iPhone and Mac photos are often HEIC (HEVC-compressed), which the server's
// image library cannot decode, and they are not always labelled as HEIC: a
// renamed or exported photo can arrive as "image/jpeg" or "image/avif". So we
// look at the file's first bytes, and when it is HEIC we let the browser decode
// it (Safari and iOS can) and re-encode it as a JPEG before uploading.

const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs"])

export const HEIC_NOT_SUPPORTED_MESSAGE =
  "This photo is in HEIC format, which this browser can't convert. " +
  "Please save it as a JPEG or PNG (on a Mac: open it in Preview, then File → Export) and try again."

/** True when the file is a HEIC/HEIF image, by its bytes, type or name. */
export async function isHeicImage(file: File): Promise<boolean> {
  if (/^image\/hei[cf](-sequence)?$/i.test(file.type)) return true
  if (/\.hei[cf]$/i.test(file.name)) return true
  try {
    // ISO-BMFF: [size:4]["ftyp"][major brand:4][minor version:4][compatible brands...]
    const head = new Uint8Array(await file.slice(0, 64).arrayBuffer())
    const text = (from: number) => String.fromCharCode(...head.slice(from, from + 4))
    if (head.length < 16 || text(4) !== "ftyp") return false
    const boxSize = Math.min(head.length, (head[0] << 24) | (head[1] << 16) | (head[2] << 8) | head[3])
    if (HEIC_BRANDS.has(text(8))) return true
    for (let i = 16; i + 4 <= boxSize; i += 4) {
      if (HEIC_BRANDS.has(text(i))) return true
    }
  } catch {
    // unreadable: let the server decide
  }
  return false
}

/** Decode the image with the browser and re-encode it as a JPEG File. */
async function convertToJpeg(file: File): Promise<File> {
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error("decode failed"))
      el.src = url
    })
    const canvas = document.createElement("canvas")
    // naturalWidth/Height already include the photo's orientation.
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    const ctx = canvas.getContext("2d")
    if (!ctx || !canvas.width || !canvas.height) throw new Error("no canvas")
    ctx.drawImage(img, 0, 0)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9))
    if (!blob) throw new Error("encode failed")
    const name = file.name.replace(/\.[^.]*$/, "") || "photo"
    return new File([blob], `${name}.jpg`, { type: "image/jpeg" })
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** Turn a HEIC photo into a JPEG; any other image is returned unchanged. */
export async function prepareImageForUpload(file: File): Promise<File> {
  if (!(await isHeicImage(file))) return file
  try {
    return await convertToJpeg(file)
  } catch {
    throw new Error(HEIC_NOT_SUPPORTED_MESSAGE)
  }
}

/**
 * Upload an image through /api/upload/image. Throws an Error whose message is
 * fit to show the user.
 */
export async function uploadImage(file: File): Promise<{ fileUrl: string; fileName: string; assetType: string }> {
  const ready = await prepareImageForUpload(file)
  const form = new FormData()
  form.append("file", ready)
  const res = await fetch("/api/upload/image", { method: "POST", body: form })
  if (!res.ok) {
    const err = await res.json().catch(() => ({})) as { message?: string }
    throw new Error(err.message ?? "Image upload failed")
  }
  return await res.json() as { fileUrl: string; fileName: string; assetType: string }
}
