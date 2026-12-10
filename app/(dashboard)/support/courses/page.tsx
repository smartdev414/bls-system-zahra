"use client"

import { CoursesManager } from "@/components/admin/courses-manager"

export default function SupportCoursesPage() {
  // Support staff build course content with the same editor admins use.
  return <CoursesManager builderBase="/support/courses" />
}
