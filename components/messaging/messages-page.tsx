import { Suspense } from "react"
import { redirect } from "next/navigation"
import { getSession } from "@/lib/auth"
import prisma from "@/lib/prisma"
import MessagingCenter from "./messaging-center"

/** The messages screen for any role: who is signed in comes from the server, not the browser. */
export async function MessagesPage() {
  const session = await getSession()
  if (!session) redirect("/login")
  const user = await prisma.user.findUnique({ where: { id: session.sub }, select: { avatarUrl: true } })
  return (
    <Suspense>
      <MessagingCenter me={{ id: session.sub, name: session.name, avatarUrl: user?.avatarUrl ?? null, role: session.role }} />
    </Suspense>
  )
}
