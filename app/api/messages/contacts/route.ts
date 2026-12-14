import { NextRequest, NextResponse } from "next/server"
import prisma from "@/lib/prisma"
import { getSession } from "@/lib/auth"
import { withAudit } from "@/lib/audit"
import { isStaff, courseTeachScope } from "@/lib/permissions"
import { canCreateGroups, contactScope } from "@/lib/messaging"

/** Staff can message everyone, so their list is searched rather than listed whole. */
const STAFF_PAGE = 60

/**
 * The people the caller may start a conversation with (see contactScope in
 * lib/messaging.ts), optionally filtered by `?q=`. For tutors and staff, also
 * `sets` — their courses and student groups — to fill a new group in one go.
 */
async function handleGET(req: NextRequest) {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 })

    const q = (req.nextUrl.searchParams.get("q") ?? "").trim().slice(0, 100)
    const staff = isStaff(session.role)
    const search = q
      ? { OR: [{ name: { contains: q, mode: "insensitive" as const } }, ...(staff ? [{ email: { contains: q, mode: "insensitive" as const } }] : [])] }
      : {}

    const contacts = await prisma.user.findMany({
      where: { AND: [contactScope(session), search] },
      select: { id: true, name: true, avatarUrl: true, role: true },
      orderBy: [{ role: "asc" }, { name: "asc" }],
      ...(staff ? { take: STAFF_PAGE } : {}),
    })

    let sets: { id: string; label: string; memberIds: string[] }[] = []
    if (canCreateGroups(session.role) && !q) {
      const [courses, groups] = await Promise.all([
        prisma.course.findMany({
          where: { ...courseTeachScope(session), status: "PUBLISHED", enrollments: { some: {} } },
          select: {
            id: true, title: true,
            enrollments: { where: { student: { status: "ACTIVE" } }, select: { studentId: true } },
          },
          orderBy: { title: "asc" },
          take: 100,
        }),
        prisma.studentGroup.findMany({
          where: staff ? {} : { tutorId: session.sub },
          select: {
            id: true, name: true,
            members: { where: { student: { status: "ACTIVE" } }, select: { studentId: true } },
          },
          orderBy: { name: "asc" },
          take: 100,
        }),
      ])
      sets = [
        ...courses.map((c) => ({ id: `course:${c.id}`, label: `Course: ${c.title}`, memberIds: c.enrollments.map((e) => e.studentId) })),
        ...groups.map((g) => ({ id: `group:${g.id}`, label: `Group: ${g.name}`, memberIds: g.members.map((m) => m.studentId) })),
      ].filter((s) => s.memberIds.length > 0)
    }

    return NextResponse.json({
      contacts,
      sets,
      canCreateGroups: canCreateGroups(session.role),
      // Staff only see the first page; the dialog asks them to search.
      partial: staff && contacts.length === STAFF_PAGE,
    })
  } catch (err) {
    console.error("[GET /api/messages/contacts]", err)
    return NextResponse.json({ message: "Internal server error" }, { status: 500 })
  }
}

export const GET = withAudit(handleGET)
