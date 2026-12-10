import { NextRequest, NextResponse } from "next/server"
import prisma from "@/lib/prisma"
import { getSession } from "@/lib/auth"
import { withAudit } from "@/lib/audit"
import { lessonEditScope } from "@/lib/tutor-access"
import { courseTeachScope } from "@/lib/permissions"
import { parseReleaseAt } from "@/lib/lesson-release"

async function verifyLessonOwnership(lessonId: string, scope: NonNullable<Awaited<ReturnType<typeof lessonEditScope>>>) {
  const lesson = await prisma.lesson.findFirst({
    where: { id: lessonId, section: { course: scope } },
    include: { section: { include: { course: { select: { tutorId: true, id: true } } } } },
  })
  return lesson
}

async function handleGET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 })
    // Support staff may read course content too (view only: editing below
    // still needs "lessons.manage" or a teacher's Lessons switch).
    if (session.role !== "TUTOR" && session.role !== "ADMIN" && session.role !== "SUPPORT") {
      return NextResponse.json({ message: "Forbidden" }, { status: 403 })
    }

    const { id } = await params
    // Reading is open to the course's teachers; changing it is not (see PUT).
    const lesson = await prisma.lesson.findFirst({
      where: { id, section: { course: courseTeachScope(session) } },
      select: { id: true },
    })
    if (!lesson) return NextResponse.json({ message: "Lesson not found" }, { status: 404 })

    const full = await prisma.lesson.findUnique({
      where: { id },
      include: {
        assets: { orderBy: { order: "asc" } },
        // A test's questions and how it is passed are on the bank test it shows.
        test: {
          include: {
            questions: {
              orderBy: { order: "asc" },
              include: { options: { orderBy: { order: "asc" } } },
            },
          },
        },
        section: { select: { courseId: true, title: true, course: { select: { title: true } } } },
      },
    })

    // The test's questions and settings are also given at the top, where they
    // were before tests moved to the bank — the mobile app still reads them there.
    const test = full?.test ?? null
    return NextResponse.json({
      lesson: full && {
        ...full,
        questions: test?.questions ?? [],
        passMark: test?.passMark ?? null,
        maxAttempts: test?.maxAttempts ?? null,
        testKind: test?.testKind ?? null,
        storyUrl: test?.storyUrl ?? null,
      },
      canEdit: (await lessonEditScope(session)) !== null,
    })
  } catch (err) {
    console.error("[GET /api/tutor/lessons/[id]]", err)
    return NextResponse.json({ message: "Internal server error" }, { status: 500 })
  }
}

async function handlePUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 })
    // Admins, or a teacher with the "Lessons" switch on a course they teach.
    const scope = await lessonEditScope(session)
    if (!scope) {
      return NextResponse.json({ message: "Forbidden" }, { status: 403 })
    }

    const { id } = await params
    const lesson = await verifyLessonOwnership(id, scope)
    if (!lesson) return NextResponse.json({ message: "Lesson not found" }, { status: 404 })

    const body = await req.json() as {
      title?: string
      description?: string
      type?: "VIDEO" | "TEXT" | "QUIZ"
      isFree?: boolean
      /** ISO date-time students get the lesson; null = straight away. */
      releaseAt?: string | null
    }

    const releaseAt = body.releaseAt === undefined ? undefined : parseReleaseAt(body.releaseAt)
    if (body.releaseAt !== undefined && releaseAt === undefined) {
      return NextResponse.json({ message: "Release date is not a valid date" }, { status: 400 })
    }

    // A test is named and changed in the test bank, and is never turned into
    // another kind of lesson here.
    const isTest = lesson.type === "QUIZ"

    const updated = await prisma.lesson.update({
      where: { id },
      data: {
        ...(!isTest && body.title?.trim() && { title: body.title.trim() }),
        ...(!isTest && body.description !== undefined && { description: body.description?.trim() ?? null }),
        ...(!isTest && body.type && body.type !== "QUIZ" && { type: body.type }),
        ...(typeof body.isFree === "boolean" && { isFree: body.isFree }),
        ...(releaseAt !== undefined && { releaseAt }),
      },
      include: { assets: { orderBy: { order: "asc" } } },
    })

    return NextResponse.json({ lesson: updated })
  } catch (err) {
    console.error("[PUT /api/tutor/lessons/[id]]", err)
    return NextResponse.json({ message: "Internal server error" }, { status: 500 })
  }
}

async function handleDELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 })
    // Admins, or a teacher with the "Lessons" switch on a course they teach.
    const scope = await lessonEditScope(session)
    if (!scope) {
      return NextResponse.json({ message: "Forbidden" }, { status: 403 })
    }

    const { id } = await params
    const lesson = await verifyLessonOwnership(id, scope)
    if (!lesson) return NextResponse.json({ message: "Lesson not found" }, { status: 404 })

    await prisma.lesson.delete({ where: { id } })
    return NextResponse.json({ message: "Lesson deleted" })
  } catch (err) {
    console.error("[DELETE /api/tutor/lessons/[id]]", err)
    return NextResponse.json({ message: "Internal server error" }, { status: 500 })
  }
}

export const GET = withAudit(handleGET)
export const PUT = withAudit(handlePUT)
export const DELETE = withAudit(handleDELETE)
