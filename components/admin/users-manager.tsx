"use client"

import { useState } from "react"
import { useRememberedState } from "@/hooks/use-remembered-state"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import {
  Users, Search, Loader2, ShieldCheck, ShieldOff, UserCog, MoreHorizontal, ChevronRight,
  UserCheck, Trash2, Clock, Check, X, BookOpen, SlidersHorizontal, VideoOff, Video, Pencil,
  PauseCircle, PlayCircle, KeyRound, Copy, RefreshCw,
} from "lucide-react"
import { Card, CardContent } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
  DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import { useFetch, usePatchCallback, usePostCallback, useDeleteCallback } from "@/hooks/use-fetch"
import { useDebounce } from "@/hooks/use-debounce"
import { toast } from "sonner"
import { Pagination } from "@/components/ui/pagination"
import { can, roleLabel, type AppRole } from "@/lib/permissions"
import { TUTOR_AREAS, type TutorAccess, type TutorArea } from "@/lib/tutor-areas"

// ─── Types ────────────────────────────────────────────────────────────────────

type UserItem = {
  id: string
  name: string
  email: string
  role: AppRole
  status: "PENDING" | "ACTIVE" | "REJECTED" | "SUSPENDED"
  /** What a student told us at sign-up, to help decide whether to approve. */
  signupNote: string | null
  /** When staff suspended this student, and their (staff-only) note on why. */
  suspendedAt: string | null
  suspendedReason: string | null
  bslLevel: string | null
  createdAt: string
  isVerified: boolean | null
  /** A teacher's switches (what they may change); null for everyone else. */
  access: TutorAccess | null
  /** A student left out of class recordings (safeguarding); null for staff. */
  recordingOptOut: boolean | null
  enrollmentCount: number
  courseCount: number
}

type UsersData = {
  users: UserItem[]
  total: number
  awaitingCount: number
  suspendedCount: number
  page: number
  totalPages: number
}

function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })
}

/** Someone staff still have to decide on: a new student, or a tutor not yet verified. */
function isAwaiting(user: UserItem): boolean {
  return (user.role === "STUDENT" && user.status === "PENDING") || (user.role === "TUTOR" && user.isVerified === false)
}

const roleColor: Record<string, string> = {
  STUDENT: "bg-blue-100 text-blue-700 border-blue-200",
  TUTOR: "bg-violet-100 text-violet-700 border-violet-200",
  SUPPORT: "bg-amber-100 text-amber-700 border-amber-200",
  ADMIN: "bg-rose-100 text-rose-700 border-rose-200",
}

/** Roles a staff member may hand out. Only admins can create more staff — see
 *  the matching `users.assignStaffRole` check in PATCH /api/admin/users/[id]. */
const ASSIGNABLE_ROLES: Record<"admin" | "support", AppRole[]> = {
  admin: ["STUDENT", "TUTOR", "SUPPORT", "ADMIN"],
  support: ["STUDENT", "TUTOR"],
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export function UsersManager({ viewerRole = "ADMIN" }: { viewerRole?: AppRole } = {}) {
  const assignableRoles = viewerRole === "ADMIN" ? ASSIGNABLE_ROLES.admin : ASSIGNABLE_ROLES.support
  const canDelete = can(viewerRole, "users.delete")
  const canSetAccess = can(viewerRole, "users.tutorAccess")
  // Setting someone's password is for administrators only, not the support team.
  const canSetPassword = viewerRole === "ADMIN"
  const [query, setQuery] = useRememberedState("query", "")
  const [roleFilter, setRoleFilter] = useRememberedState("roleFilter", "all")
  const [page, setPage] = useRememberedState("page", 1)

  // The waiting list and the suspended list live in the URL so a notification
  // (or a bookmark) can link straight to them.
  const router = useRouter()
  const pathname = usePathname()
  const statusParam = useSearchParams().get("status")
  const showAwaiting = statusParam === "pending"
  const showSuspended = statusParam === "suspended"
  function showList(status: "pending" | "suspended" | null) {
    router.replace(status ? `${pathname}?status=${status}` : pathname)
    setPage(1)
  }
  function toggleAwaiting() { showList(showAwaiting ? null : "pending") }

  const debouncedQuery = useDebounce(query)

  const params = new URLSearchParams()
  if (debouncedQuery) params.set("q", debouncedQuery)
  if (roleFilter !== "all") params.set("role", roleFilter)
  if (showAwaiting) params.set("status", "pending")
  if (showSuspended) params.set("status", "suspended")
  params.set("page", String(page))

  const { data, loading, refetch } = useFetch<UsersData>(`/api/admin/users?${params.toString()}`, {
    errorMessage: "Could not load users",
  })

  const roleTabs: { value: string; label: string }[] = [
    { value: "all", label: "Everyone" },
    { value: "STUDENT", label: "Students" },
    { value: "TUTOR", label: "Tutors" },
    ...(viewerRole === "ADMIN"
      ? [{ value: "SUPPORT", label: "Support Team" }, { value: "ADMIN", label: "Admins" }]
      : []),
  ]
  const filtered = Boolean(debouncedQuery) || roleFilter !== "all" || showAwaiting || showSuspended
  const awaitingCount = data?.awaitingCount ?? 0
  const suspendedCount = data?.suspendedCount ?? 0

  return (
    <div className="flex flex-col gap-5">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-black tracking-tight flex items-center gap-2">
          <Users className="size-6 text-primary" /> Users
        </h1>
        <p className="text-muted-foreground mt-1">
          {!data
            ? " "
            : showAwaiting
              ? `${data.total} waiting for approval`
              : showSuspended
                ? `${data.total} suspended student${data.total === 1 ? "" : "s"}`
                : filtered
                ? `${data.total} match${data.total === 1 ? "es" : ""}`
                : `${data.total} user${data.total !== 1 ? "s" : ""} registered`}
        </p>
      </div>

      {/* Waiting for approval — the one thing that needs doing, so it stands out */}
      {awaitingCount > 0 && !showAwaiting && (
        <button
          type="button"
          onClick={toggleAwaiting}
          className="flex items-center gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-left text-amber-900 transition-colors hover:bg-amber-100"
        >
          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-amber-200/70">
            <Clock className="size-4" />
          </span>
          <span className="flex-1 min-w-0">
            <span className="block font-semibold text-sm">
              {awaitingCount} {awaitingCount === 1 ? "person is" : "people are"} waiting for approval
            </span>
            <span className="block text-xs text-amber-800/80">Tap to see them</span>
          </span>
          <ChevronRight className="size-4 shrink-0" />
        </button>
      )}
      {showAwaiting && (
        <div className="flex items-center gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-900">
          <Clock className="size-4 shrink-0" />
          <span className="flex-1 text-sm font-semibold">Showing only people waiting for approval</span>
          <Button size="sm" variant="outline" className="bg-background" onClick={toggleAwaiting}>Show everyone</Button>
        </div>
      )}
      {showSuspended && (
        <div className="flex items-center gap-3 rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-rose-900">
          <PauseCircle className="size-4 shrink-0" />
          <span className="flex-1 text-sm font-semibold">
            Suspended students — they can&apos;t use the website or app until you lift the suspension
          </span>
          <Button size="sm" variant="outline" className="bg-background" onClick={() => showList(null)}>Show everyone</Button>
        </div>
      )}

      {/* Search + role */}
      <div className="flex flex-col gap-3">
        <div className="relative w-full sm:max-w-md">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
          <Input
            placeholder="Search by name or email"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setPage(1) }}
            className="pl-9 pr-9 h-10"
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => { setQuery(""); setPage(1) }}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="size-4" />
            </button>
          )}
        </div>
        <div className="flex gap-1.5 overflow-x-auto pb-1 -mb-1">
          {roleTabs.map((t) => {
            const on = roleFilter === t.value
            return (
              <button
                key={t.value}
                type="button"
                onClick={() => { setRoleFilter(t.value); setPage(1) }}
                className={`shrink-0 rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors ${
                  on ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted"
                }`}
              >
                {t.label}
              </button>
            )
          })}
          {(suspendedCount > 0 || showSuspended) && (
            <button
              type="button"
              onClick={() => showList(showSuspended ? null : "suspended")}
              className={`shrink-0 inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors ${
                showSuspended
                  ? "border-rose-600 bg-rose-600 text-white"
                  : "border-rose-200 text-rose-700 bg-background hover:bg-rose-50"
              }`}
            >
              <PauseCircle className="size-3.5" /> Suspended
              <span className={`rounded-full px-1.5 text-xs ${showSuspended ? "bg-white/25" : "bg-rose-100"}`}>
                {suspendedCount}
              </span>
            </button>
          )}
        </div>
      </div>

      {!data && loading ? (
        <div className="flex flex-col gap-2">
          {[0, 1, 2, 3].map((i) => (
            <Card key={i} className="shadow-sm py-0">
              <CardContent className="p-4 flex items-center gap-4 animate-pulse">
                <div className="size-11 rounded-full bg-muted" />
                <div className="flex-1 flex flex-col gap-2">
                  <div className="h-3.5 w-40 rounded bg-muted" />
                  <div className="h-3 w-56 rounded bg-muted" />
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      ) : data?.users.length ? (
        <div className={`flex flex-col gap-2 transition-opacity ${loading ? "opacity-60" : ""}`}>
          {data.users.map((user) => (
            <UserRow
              key={user.id}
              user={user}
              onMutated={refetch}
              assignableRoles={assignableRoles}
              canDelete={canDelete}
              canSetAccess={canSetAccess}
              canSetPassword={canSetPassword}
            />
          ))}
        </div>
      ) : (
        <Card className="shadow-sm">
          <CardContent className="py-16 flex flex-col items-center gap-3 text-center">
            <Users className="size-10 text-muted-foreground" />
            <p className="font-semibold">
              {showAwaiting
                ? "Nobody is waiting for approval"
                : showSuspended
                  ? "No students are suspended"
                  : debouncedQuery
                  ? `No one matches “${debouncedQuery}”`
                  : "No users found"}
            </p>
            {debouncedQuery && (
              <Button variant="outline" size="sm" onClick={() => { setQuery(""); setPage(1) }}>Clear search</Button>
            )}
          </CardContent>
        </Card>
      )}

      {data && data.totalPages > 1 && (
        <Pagination page={page} totalPages={data.totalPages} onPageChange={setPage} className="mt-2" />
      )}
    </div>
  )
}

// ─── User row — owns its own mutation hooks ───────────────────────────────────

const avatarColor: Record<string, string> = {
  STUDENT: "bg-blue-100 text-blue-700",
  TUTOR: "bg-violet-100 text-violet-700",
  SUPPORT: "bg-amber-100 text-amber-700",
  ADMIN: "bg-rose-100 text-rose-700",
}

function UserRow({
  user,
  onMutated,
  assignableRoles,
  canDelete,
  canSetAccess,
  canSetPassword,
}: {
  user: UserItem
  onMutated: () => void
  assignableRoles: AppRole[]
  canDelete: boolean
  canSetAccess: boolean
  canSetPassword: boolean
}) {
  const initials = user.name.split(" ").filter(Boolean).map((n) => n[0]).join("").toUpperCase().slice(0, 2)
  // Sign-ups often only give a first name; nudge staff to add the rest.
  const firstNameOnly = !user.name.trim().includes(" ")
  const [approving, setApproving] = useState(false)
  const [accessOpen, setAccessOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const [suspending, setSuspending] = useState(false)
  const [settingPassword, setSettingPassword] = useState(false)

  const { execute: updateRole } = usePatchCallback<
    { user: UserItem },
    { role: AppRole }
  >(`/api/admin/users/${user.id}`, {
    successMessage: "Role updated",
    errorMessage: "Could not update role",
    onSuccess: () => onMutated(),
  })

  const { execute: toggleVerified, loading: verifying } = usePatchCallback<
    { user: UserItem },
    { isVerified: boolean }
  >(`/api/admin/users/${user.id}`, {
    successMessage: (d) => `Tutor ${(d as { user: { tutorProfile?: { isVerified: boolean } } }).user.tutorProfile?.isVerified ? "verified" : "unverified"}`,
    errorMessage: "Could not update verification",
    onSuccess: () => onMutated(),
  })

  const { execute: setRecordingOptOut } = usePatchCallback<
    { user: { recordingOptOut: boolean } },
    { recordingOptOut: boolean }
  >(`/api/admin/users/${user.id}`, {
    successMessage: (d) => d.user.recordingOptOut
      ? `${user.name} is left out of class recordings`
      : `${user.name} can be in class recordings again`,
    errorMessage: "Could not update",
    onSuccess: () => onMutated(),
  })

  const { execute: setStatus, loading: deciding } = usePatchCallback<
    { user: UserItem },
    { status: "ACTIVE" | "REJECTED"; courseIds?: string[] }
  >(`/api/admin/users/${user.id}`, {
    successMessage: (d) => (d.user.status === "ACTIVE" ? `${user.name} approved` : `${user.name} not approved`),
    errorMessage: "Could not update the account",
    onSuccess: () => { setApproving(false); onMutated() },
  })

  const { execute: setSuspended, loading: suspendSaving } = usePatchCallback<
    { user: UserItem },
    { suspended: boolean; suspendedReason?: string }
  >(`/api/admin/users/${user.id}`, {
    successMessage: (d) => (d.user.status === "SUSPENDED"
      ? `${user.name} is suspended`
      : `${user.name} is back — their suspension is lifted`),
    errorMessage: "Could not update the account",
    onSuccess: () => { setSuspending(false); onMutated() },
  })
  const isSuspended = user.role === "STUDENT" && user.status === "SUSPENDED"

  const { execute: deleteUser, loading: deleting } = useDeleteCallback(
    `/api/admin/users/${user.id}`,
    {
      successMessage: "User deleted",
      // No errorMessage: the server explains why (e.g. the tutor still owns courses).
      onSuccess: () => onMutated(),
    }
  )

  const joined = shortDate(user.createdAt)
  const awaiting = isAwaiting(user)

  return (
    <Card className={`shadow-sm py-0 transition-colors ${awaiting ? "ring-amber-300" : isSuspended ? "ring-rose-300" : ""}`}>
      <CardContent className="p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-4">
          <div className="flex items-start gap-3 flex-1 min-w-0">
            <Avatar className="size-11 shrink-0">
              <AvatarFallback className={`font-semibold text-sm ${avatarColor[user.role] ?? "bg-primary/10 text-primary"}`}>
                {initials || "?"}
              </AvatarFallback>
            </Avatar>

            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => setEditing(true)}
                  title="Edit name"
                  className="group inline-flex items-center gap-1.5 rounded font-semibold text-[0.9375rem] leading-tight text-left hover:text-primary"
                >
                  <span className="break-words">{user.name}</span>
                  <Pencil className="size-3.5 shrink-0 text-muted-foreground/60 group-hover:text-primary" />
                </button>
                <Badge variant="outline" className={`text-[0.625rem] ${roleColor[user.role]}`}>
                  {roleLabel(user.role)}
                </Badge>
                {user.bslLevel && (
                  <Badge variant="outline" className="text-[0.625rem]">
                    {user.bslLevel.replace(/^L(\d)$/, "Level $1")}
                  </Badge>
                )}
                {user.role === "TUTOR" && user.isVerified && (
                  <Badge variant="outline" className="text-[0.625rem] bg-emerald-50 text-emerald-700 border-emerald-200">
                    <UserCheck className="size-2.5 mr-1" /> Verified
                  </Badge>
                )}
                {awaiting && (
                  <Badge variant="outline" className="text-[0.625rem] bg-amber-50 text-amber-700 border-amber-200">
                    <Clock className="size-2.5 mr-1" /> Waiting for approval
                  </Badge>
                )}
                {user.recordingOptOut && (
                  <Badge variant="outline" className="text-[0.625rem] bg-slate-100 text-slate-700 border-slate-300">
                    <VideoOff className="size-2.5 mr-1" /> Not recorded
                  </Badge>
                )}
                {isSuspended && (
                  <Badge variant="outline" className="text-[0.625rem] bg-rose-50 text-rose-700 border-rose-200">
                    <PauseCircle className="size-2.5 mr-1" />
                    Suspended{user.suspendedAt ? ` since ${shortDate(user.suspendedAt)}` : ""}
                  </Badge>
                )}
                {user.role === "STUDENT" && user.status === "REJECTED" && (
                  <Badge variant="outline" className="text-[0.625rem] bg-rose-50 text-rose-700 border-rose-200">
                    Not approved
                  </Badge>
                )}
              </div>
              <p className="text-sm text-muted-foreground break-all mt-0.5">{user.email}</p>
              {firstNameOnly && (
                <button
                  type="button"
                  onClick={() => setEditing(true)}
                  className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                >
                  <Pencil className="size-3" /> Add their full name
                </button>
              )}
              {isSuspended && user.suspendedReason && (
                <p className="text-xs mt-1.5 rounded-md bg-rose-50 px-2.5 py-1.5 text-rose-900 break-words">
                  <span className="font-semibold">Why suspended:</span> {user.suspendedReason}
                </p>
              )}
              {user.signupNote && (
                <p className="text-xs mt-1.5 rounded-md bg-muted/60 px-2.5 py-1.5 italic text-foreground/80 break-words">
                  &ldquo;{user.signupNote}&rdquo;
                </p>
              )}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground mt-1.5">
                {user.role === "STUDENT" && (
                  <span>{user.enrollmentCount} course{user.enrollmentCount === 1 ? "" : "s"}</span>
                )}
                {user.role === "TUTOR" && (
                  <span>Teaches {user.courseCount} course{user.courseCount === 1 ? "" : "s"}</span>
                )}
                <span>Joined {joined}</span>
              </div>
            </div>
          </div>

          {/* Actions — the next step stays visible; everything else is under ⋯ */}
          <div className="flex items-center justify-end gap-2 sm:shrink-0">
            {isSuspended && (
              <Button
                size="sm"
                disabled={suspendSaving}
                onClick={() => {
                  if (window.confirm(`Lift ${user.name}'s suspension? They can sign in and use their courses again straight away.`)) {
                    setSuspended({ suspended: false })
                  }
                }}
                className="flex-1 sm:flex-none bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                <PlayCircle className="size-3.5 mr-1" /> Lift suspension
              </Button>
            )}
            {user.role === "STUDENT" && (user.status === "PENDING" || user.status === "REJECTED") && (
              <Button
                size="sm"
                disabled={deciding}
                onClick={() => setApproving(true)}
                className="flex-1 sm:flex-none bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                <Check className="size-3.5 mr-1" /> Approve
              </Button>
            )}
            {user.role === "STUDENT" && user.status === "PENDING" && (
              <Button
                variant="outline"
                size="sm"
                disabled={deciding}
                className="flex-1 sm:flex-none text-destructive border-destructive/30"
                onClick={() => {
                  if (window.confirm(`Turn down ${user.name}? They won't be able to use the platform, and we'll email them to say so.`)) {
                    setStatus({ status: "REJECTED" })
                  }
                }}
              >
                <X className="size-3.5 mr-1" /> Reject
              </Button>
            )}
            {user.role === "TUTOR" && !user.isVerified && (
              <Button
                size="sm"
                disabled={verifying}
                onClick={() => toggleVerified({ isVerified: true })}
                className="flex-1 sm:flex-none bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                <ShieldCheck className="size-3.5 mr-1" /> Approve
              </Button>
            )}

            <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
              <Pencil className="size-3.5 mr-1" /> Edit name
            </Button>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon" className="size-8 shrink-0" aria-label={`More for ${user.name}`}>
                  <MoreHorizontal className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    <UserCog className="size-4 mr-2" /> Change role
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    {assignableRoles.map((role) => (
                      <DropdownMenuItem
                        key={role}
                        disabled={user.role === role}
                        onSelect={() => updateRole({ role })}
                      >
                        {user.role === role ? <Check className="size-4 mr-2" /> : <span className="w-4 mr-2" />}
                        {roleLabel(role)}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                {user.role === "TUTOR" && user.access && canSetAccess && (
                  <DropdownMenuItem onSelect={() => setAccessOpen(true)}>
                    <SlidersHorizontal className="size-4 mr-2" /> What they can change
                  </DropdownMenuItem>
                )}
                {user.role === "TUTOR" && user.isVerified && (
                  <DropdownMenuItem onSelect={() => toggleVerified({ isVerified: false })}>
                    <ShieldOff className="size-4 mr-2" /> Unverify tutor
                  </DropdownMenuItem>
                )}
                {user.role === "STUDENT" && user.recordingOptOut !== null && (
                  // Safeguarding: keeps this student's face out of every class
                  // recording. The student can't turn it back off themselves.
                  <DropdownMenuItem onSelect={() => setRecordingOptOut({ recordingOptOut: !user.recordingOptOut })}>
                    {user.recordingOptOut
                      ? <><Video className="size-4 mr-2" /> Allow in recordings</>
                      : <><VideoOff className="size-4 mr-2" /> Keep out of recordings</>}
                  </DropdownMenuItem>
                )}
                {user.role === "STUDENT" && user.status === "ACTIVE" && (
                  <DropdownMenuItem
                    className="text-rose-700 focus:text-rose-700"
                    onSelect={() => setSuspending(true)}
                  >
                    <PauseCircle className="size-4 mr-2" /> Suspend student…
                  </DropdownMenuItem>
                )}
                {isSuspended && (
                  <DropdownMenuItem onSelect={() => setSuspended({ suspended: false })}>
                    <PlayCircle className="size-4 mr-2" /> Lift suspension
                  </DropdownMenuItem>
                )}
                {canSetPassword && (
                  <DropdownMenuItem onSelect={() => setSettingPassword(true)}>
                    <KeyRound className="size-4 mr-2" /> Reset password…
                  </DropdownMenuItem>
                )}
                {canDelete && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      disabled={deleting}
                      className="text-destructive focus:text-destructive"
                      onSelect={() => {
                        if (
                          window.confirm(
                            `Delete ${user.name} (${user.email})? Their enrolments, certificates, messages and reviews are removed too. This cannot be undone.`
                          )
                        ) {
                          deleteUser()
                        }
                      }}
                    >
                      <Trash2 className="size-4 mr-2" /> Delete user
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </CardContent>
      {editing && (
        <EditNameDialog user={user} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); onMutated() }} />
      )}
      {settingPassword && <ResetPasswordDialog user={user} onClose={() => setSettingPassword(false)} />}
      {suspending && (
        <SuspendDialog
          user={user}
          saving={suspendSaving}
          onSuspend={(reason) => setSuspended({ suspended: true, suspendedReason: reason })}
          onClose={() => setSuspending(false)}
        />
      )}
      {approving && (
        <ApproveDialog
          user={user}
          saving={deciding}
          onApprove={(courseIds) => setStatus({ status: "ACTIVE", courseIds })}
          onClose={() => setApproving(false)}
        />
      )}
      {accessOpen && user.access && (
        // The list reloads once the dialog closes; reloading after each switch
        // would unmount this row and close the dialog mid-way.
        <AccessDialog user={user} access={user.access} onClose={() => { setAccessOpen(false); onMutated() }} />
      )}
    </Card>
  )
}

// ─── Edit name — fix what someone typed at sign-up ───────────────────────────

function EditNameDialog({ user, onClose, onSaved }: {
  user: UserItem
  onClose: () => void
  onSaved: () => void
}) {
  const [name, setName] = useState(user.name)
  const { execute: save, loading: saving } = usePatchCallback<{ user: UserItem }, { name: string }>(
    `/api/admin/users/${user.id}`,
    {
      successMessage: "Name updated",
      // No errorMessage: the server says what's wrong with the name.
      onSuccess: () => onSaved(),
    },
  )
  const trimmed = name.replace(/\s+/g, " ").trim()
  const unchanged = trimmed === user.name

  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Edit name</DialogTitle>
          <DialogDescription>{user.email}</DialogDescription>
        </DialogHeader>
        <form
          id={`edit-name-${user.id}`}
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (unchanged) { onClose(); return }
            if (trimmed) save({ name: trimmed })
          }}
        >
          <Label htmlFor={`name-${user.id}`}>Full name</Label>
          <Input
            id={`name-${user.id}`}
            autoFocus
            value={name}
            maxLength={100}
            placeholder="First and last name"
            onChange={(e) => setName(e.target.value)}
            className="h-11 text-base"
          />
          <p className="text-xs text-muted-foreground">This is the name tutors and classmates see.</p>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" form={`edit-name-${user.id}`} disabled={saving || !trimmed}>
            {saving ? <Loader2 className="size-4 animate-spin mr-1.5" /> : <Check className="size-4 mr-1.5" />}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ─── Reset password — an admin sets one and passes it on ─────────────────────

/** Twelve characters that are easy to read out or type: no 0/O, 1/l/I. */
function generatePassword(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789"
  const bytes = new Uint32Array(12)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (n) => chars[n % chars.length]).join("")
}

function ResetPasswordDialog({ user, onClose }: { user: UserItem; onClose: () => void }) {
  const [password, setPassword] = useState(generatePassword)
  const [done, setDone] = useState(false)
  const { execute: save, loading: saving } = usePostCallback<{ message: string }, { password: string }>(
    `/api/admin/users/${user.id}/password`,
    {
      successMessage: `Password reset for ${user.name}`,
      // No errorMessage: the server says what's wrong.
      onSuccess: () => setDone(true),
    },
  )
  const tooShort = password.length < 8

  async function copy() {
    try {
      await navigator.clipboard.writeText(password)
      toast.success("Password copied")
    } catch {
      toast.error("Could not copy — select it and copy it by hand")
    }
  }

  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{done ? "Password reset" : "Reset password"}</DialogTitle>
          <DialogDescription>{user.name} · {user.email}</DialogDescription>
        </DialogHeader>
        {done ? (
          <div className="flex flex-col gap-3">
            <p className="text-sm">
              Their new password is below. Send it to {user.name} — it isn&apos;t shown again once you close this.
              They can change it in Settings after signing in.
            </p>
            <div className="flex items-center gap-2">
              <code className="flex-1 rounded-md border bg-muted px-3 py-2 font-mono text-base select-all break-all">{password}</code>
              <Button variant="outline" size="icon" onClick={copy} aria-label="Copy password"><Copy className="size-4" /></Button>
            </div>
          </div>
        ) : (
          <form
            id={`reset-password-${user.id}`}
            className="flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              if (!tooShort) save({ password })
            }}
          >
            <Label htmlFor={`password-${user.id}`}>New password</Label>
            <div className="flex items-center gap-2">
              <Input
                id={`password-${user.id}`}
                autoFocus
                autoComplete="off"
                spellCheck={false}
                value={password}
                maxLength={200}
                onChange={(e) => setPassword(e.target.value)}
                className="h-11 font-mono text-base"
              />
              <Button type="button" variant="outline" size="icon" className="size-11 shrink-0" onClick={() => setPassword(generatePassword())} aria-label="Suggest another password">
                <RefreshCw className="size-4" />
              </Button>
            </div>
            <p className={`text-xs ${tooShort ? "text-destructive" : "text-muted-foreground"}`}>
              At least 8 characters. Keep the suggested one or type your own. Their old password stops working straight away,
              and any reset link already emailed to them is cancelled.
            </p>
          </form>
        )}
        <DialogFooter>
          {done ? (
            <Button onClick={onClose}>Done</Button>
          ) : (
            <>
              <Button variant="outline" onClick={onClose}>Cancel</Button>
              <Button type="submit" form={`reset-password-${user.id}`} disabled={saving || tooShort}>
                {saving ? <Loader2 className="size-4 animate-spin mr-1.5" /> : <KeyRound className="size-4 mr-1.5" />}
                Set password
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ─── Suspend — pause a student (e.g. over behaviour) until staff lift it ─────

function SuspendDialog({ user, saving, onSuspend, onClose }: {
  user: UserItem
  saving: boolean
  onSuspend: (reason: string) => void
  onClose: () => void
}) {
  const [reason, setReason] = useState("")

  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Suspend {user.name}</DialogTitle>
          <DialogDescription>
            They&apos;re signed out straight away and can&apos;t use the website or app — classes, lessons,
            tests or messages — until you lift the suspension. Their courses, groups and progress are
            kept, and they get no emails or reminders while suspended.
          </DialogDescription>
        </DialogHeader>
        <form
          id={`suspend-${user.id}`}
          className="flex flex-col gap-2"
          onSubmit={(e) => { e.preventDefault(); onSuspend(reason.trim()) }}
        >
          <Label htmlFor={`suspend-reason-${user.id}`}>Reason (only staff see this)</Label>
          <Textarea
            id={`suspend-reason-${user.id}`}
            autoFocus
            value={reason}
            maxLength={500}
            rows={3}
            placeholder="e.g. Inappropriate behaviour in the class WhatsApp group"
            onChange={(e) => setReason(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            The student only sees that their account is paused and to get in touch.
          </p>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            type="submit"
            form={`suspend-${user.id}`}
            disabled={saving}
            className="bg-rose-600 hover:bg-rose-700 text-white"
          >
            {saving ? <Loader2 className="size-4 animate-spin mr-1.5" /> : <PauseCircle className="size-4 mr-1.5" />}
            Suspend
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ─── Approve — and put them on their course in the same step ─────────────────

type CourseOption = { id: string; title: string; level: string | null; status: string; enrollmentCount: number }

function ApproveDialog({ user, saving, onApprove, onClose }: {
  user: UserItem
  saving: boolean
  onApprove: (courseIds: string[]) => void
  onClose: () => void
}) {
  const { data, loading } = useFetch<{ courses: CourseOption[] }>("/api/admin/courses?status=published&limit=100", {
    errorMessage: "Could not load courses",
  })
  const [picked, setPicked] = useState<string[]>([])
  const courses = data?.courses ?? []

  function toggle(id: string) {
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))
  }

  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Approve {user.name}</DialogTitle>
          <DialogDescription>Tick the course they&apos;re joining and they&apos;ll be on it as soon as they sign in.</DialogDescription>
        </DialogHeader>
        {user.signupNote && (
          <p className="text-sm italic rounded-lg bg-muted/50 px-3 py-2 break-words">&ldquo;{user.signupNote}&rdquo;</p>
        )}
        {loading ? (
          <div className="flex justify-center py-6"><Loader2 className="size-5 animate-spin text-primary" /></div>
        ) : courses.length === 0 ? (
          <p className="text-sm text-muted-foreground py-2">No published courses yet — you can add them to one later.</p>
        ) : (
          <div className="flex flex-col gap-1.5 max-h-72 overflow-y-auto">
            {courses.map((c) => {
              const on = picked.includes(c.id)
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => toggle(c.id)}
                  className={`flex items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors ${
                    on ? "border-primary bg-primary/5" : "hover:bg-muted/50"
                  }`}
                >
                  <span className={`flex size-5 shrink-0 items-center justify-center rounded border ${
                    on ? "bg-primary border-primary text-primary-foreground" : "border-input"
                  }`}>
                    {on && <Check className="size-3.5" />}
                  </span>
                  <BookOpen className="size-4 shrink-0 text-muted-foreground" />
                  <span className="flex-1 min-w-0">
                    <span className="block text-sm font-medium truncate">{c.title}</span>
                    <span className="block text-xs text-muted-foreground">
                      {c.enrollmentCount} student{c.enrollmentCount === 1 ? "" : "s"}
                    </span>
                  </span>
                </button>
              )
            })}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            disabled={saving}
            onClick={() => onApprove(picked)}
            className="bg-emerald-600 hover:bg-emerald-700 text-white"
          >
            {saving ? <Loader2 className="size-4 animate-spin mr-1.5" /> : <Check className="size-4 mr-1.5" />}
            {picked.length === 0
              ? "Approve"
              : `Approve & add to ${picked.length === 1 ? "course" : `${picked.length} courses`}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ─── Access — what one teacher may change ────────────────────────────────────

function AccessDialog({ user, access, onClose }: {
  user: UserItem
  access: TutorAccess
  onClose: () => void
}) {
  // Each switch saves as it is tapped; the list shows the saved state.
  const [current, setCurrent] = useState(access)
  const { execute: save, loading: saving } = usePatchCallback<
    { user: { access: TutorAccess | null } },
    { access: Partial<TutorAccess> }
  >(`/api/admin/users/${user.id}`, {
    errorMessage: "Could not save",
    successMessage: false,
    onSuccess: (d) => { if (d.user.access) setCurrent(d.user.access) },
    // Put the switch back the way it was saved.
    onError: (_e, body) => setCurrent((c) => {
      const next = { ...c }
      for (const a of Object.keys(body.access) as TutorArea[]) next[a] = !body.access[a]
      return next
    }),
  })

  function toggle(area: TutorArea) {
    setCurrent((c) => ({ ...c, [area]: !c[area] }))
    save({ access: { [area]: !current[area] } })
  }

  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>What {user.name} can change</DialogTitle>
          <DialogDescription>
            Off means view only. They can always teach their classes, upload and record their own videos, and write captions.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1.5">
          {TUTOR_AREAS.map(({ area, label, hint }) => {
            const on = current[area]
            return (
              <button
                key={area}
                type="button"
                role="switch"
                aria-checked={on}
                disabled={saving}
                onClick={() => toggle(area)}
                className={`flex items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors ${
                  on ? "border-primary bg-primary/5" : "hover:bg-muted/50"
                }`}
              >
                <span className="flex-1 min-w-0">
                  <span className="block text-sm font-medium">{label}</span>
                  <span className="block text-xs text-muted-foreground">{hint}</span>
                </span>
                <span className={`relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors ${on ? "bg-primary" : "bg-input"}`}>
                  <span className={`absolute top-0.5 size-4 rounded-full bg-background shadow transition-all ${on ? "left-[18px]" : "left-0.5"}`} />
                </span>
              </button>
            )
          })}
        </div>
        <DialogFooter>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
