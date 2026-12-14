import prisma from "@/lib/prisma"
import { revokeAppleToken } from "@/lib/apple-sign-in"
import { deleteStudentAnswerVideos } from "@/lib/test-recordings"

export type DeleteUserResult =
  | { ok: true; name: string }
  | { ok: false; reason: "not-found" }
  /** `owned` reads like "2 courses and 1 live session". */
  | { ok: false; reason: "owns-content"; name: string; owned: string }

/**
 * Permanently deletes an account and the user's own records. Used by admins
 * (DELETE /api/admin/users/[id]) and by people deleting their own account
 * (DELETE /api/user/account).
 */
export async function deleteUserAccount(id: string): Promise<DeleteUserResult> {
  const user = await prisma.user.findUnique({ where: { id } })
  if (!user) return { ok: false, reason: "not-found" }

  // Courses and hosted sessions carry other people's enrolments, attendance
  // and recordings, so they are never removed as a side effect of deleting
  // their tutor — they have to be dealt with explicitly first.
  const [courseCount, sessionCount] = await Promise.all([
    prisma.course.count({ where: { tutorId: id } }),
    prisma.liveSession.count({ where: { tutorId: id } }),
  ])
  if (courseCount > 0 || sessionCount > 0) {
    const owned = [
      courseCount > 0 && `${courseCount} course${courseCount === 1 ? "" : "s"}`,
      sessionCount > 0 && `${sessionCount} live session${sessionCount === 1 ? "" : "s"}`,
    ].filter(Boolean).join(" and ")
    return { ok: false, reason: "owns-content", name: user.name, owned }
  }

  // Most relations to User have no ON DELETE rule in the database, so a bare
  // user.delete fails on the first enrolment, message or review. Clear the
  // user's own records first; everything else cascades or nulls itself.
  await prisma.$transaction(async (tx) => {
    // Co-tutor invites this user sent stay valid — hand them to the host.
    const sentInvites = await tx.liveSessionCoTutor.findMany({
      where: { invitedById: id },
      select: { id: true, session: { select: { tutorId: true } } },
    })
    for (const invite of sentInvites) {
      await tx.liveSessionCoTutor.update({
        where: { id: invite.id },
        data: { invitedById: invite.session.tutorId },
      })
    }

    // Their direct conversations go with them; in groups, only their messages do.
    await tx.conversation.deleteMany({ where: { type: "DIRECT", members: { some: { userId: id } } } })
    await tx.message.deleteMany({ where: { senderId: id } })
    await tx.ticketComment.deleteMany({ where: { authorId: id } })
    await tx.review.deleteMany({ where: { studentId: id } })
    await tx.tutorReview.deleteMany({ where: { OR: [{ studentId: id }, { tutorId: id }] } })
    await tx.sessionJoinRequest.deleteMany({ where: { studentId: id } })
    await tx.liveSessionAttendance.deleteMany({ where: { studentId: id } })
    await tx.enrollment.deleteMany({ where: { studentId: id } })
    await tx.certEnrollment.deleteMany({ where: { studentId: id } })
    await tx.user.delete({ where: { id } })
  })
  // Their recordings in tests went with their attempts; the files go too.
  if (user.role === "STUDENT") await deleteStudentAnswerVideos(id)
  // Apple requires revoking "Sign in with Apple" when the account goes.
  await revokeAppleToken(user.appleRefreshToken)
  return { ok: true, name: user.name }
}
