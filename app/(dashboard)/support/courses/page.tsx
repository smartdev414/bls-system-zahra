"use client"

import { CoursesManager } from "@/components/admin/courses-manager"

export default function SupportCoursesPage() {
  // Opening a course shows its lessons and videos, read only.
  return <CoursesManager builderBase="/support/courses" viewOnly />
}
