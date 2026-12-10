"use client"

import { usePathname } from "next/navigation"

/**
 * The course builder pages are shared by the tutor and admin portals. This
 * returns the courses root for whichever portal is rendering them, so links
 * and redirects stay inside that portal.
 */
export function useCoursesBase(): "/admin/courses" | "/support/courses" | "/tutor/courses" {
  const pathname = usePathname()
  if (pathname?.startsWith("/admin")) return "/admin/courses"
  // Support staff read course content (view only) inside their own portal.
  if (pathname?.startsWith("/support")) return "/support/courses"
  return "/tutor/courses"
}
