"use client"

import { useEffect, useState } from "react"
import { Check, Loader2, Search, Users, X } from "lucide-react"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"
import { roleName, type ChatPerson } from "@/lib/messaging-shared"
import { initials } from "./chat-client"

export type ContactsResponse = {
  contacts: (ChatPerson & { role: string })[]
  sets: { id: string; label: string; memberIds: string[] }[]
  canCreateGroups: boolean
  partial: boolean
}

/** The caller's contacts, searched on the server (staff can reach everyone, so their list is paged). */
export function useContacts(q: string, enabled = true) {
  const [data, setData] = useState<ContactsResponse | null>(null)
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    if (!enabled) return
    const ctrl = new AbortController()
    const t = setTimeout(() => {
      setLoading(true)
      fetch(`/api/messages/contacts${q ? `?q=${encodeURIComponent(q)}` : ""}`, { signal: ctrl.signal })
        .then((r) => r.json())
        .then((d: ContactsResponse) => {
          // Keep the course/group shortcuts from the first (unsearched) load.
          setData((prev) => ({ ...d, sets: q ? prev?.sets ?? [] : d.sets }))
        })
        .catch(() => {})
        .finally(() => setLoading(false))
    }, q ? 250 : 0)
    return () => { clearTimeout(t); ctrl.abort() }
  }, [q, enabled])
  return { data, loading }
}

export function PersonRow({ person, selected, onClick, disabled, note }: {
  person: ChatPerson & { role?: string }
  selected?: boolean
  onClick: () => void
  disabled?: boolean
  note?: string
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-pressed={selected}
      className={cn(
        "flex items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors disabled:opacity-50",
        selected ? "bg-primary/10" : "hover:bg-muted",
      )}
    >
      <Avatar className="size-9 shrink-0">
        <AvatarImage src={person.avatarUrl ?? undefined} />
        <AvatarFallback className="bg-primary/10 text-primary text-xs font-bold">{initials(person.name)}</AvatarFallback>
      </Avatar>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold truncate">{person.name}</p>
        <p className="text-xs text-muted-foreground truncate">{note ?? roleName(person.role)}</p>
      </div>
      {selected !== undefined && (
        <span className={cn(
          "size-5 rounded-md border flex items-center justify-center shrink-0",
          selected ? "bg-primary border-primary text-primary-foreground" : "border-input",
        )}>
          {selected && <Check className="size-3.5" />}
        </span>
      )}
    </button>
  )
}

/**
 * Choose several people: search, tick, or add a whole course / student group
 * at once. `exclude` are already in (shown greyed).
 */
export function PeoplePicker({ selected, onChange, exclude = [] }: {
  selected: Map<string, string>
  onChange: (next: Map<string, string>) => void
  exclude?: string[]
}) {
  const [q, setQ] = useState("")
  const { data, loading } = useContacts(q.trim())
  const excluded = new Set(exclude)

  function toggle(p: ChatPerson) {
    const next = new Map(selected)
    if (next.has(p.id)) next.delete(p.id)
    else next.set(p.id, p.name)
    onChange(next)
  }

  function addSet(memberIds: string[]) {
    const next = new Map(selected)
    const names = new Map((data?.contacts ?? []).map((c) => [c.id, c.name]))
    for (const id of memberIds) if (!excluded.has(id) && !next.has(id)) next.set(id, names.get(id) ?? "")
    onChange(next)
  }

  const named = [...selected.entries()].filter(([, n]) => n)
  const unnamed = selected.size - named.length

  return (
    <div className="flex flex-col gap-2">
      {selected.size > 0 && (
        <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
          {named.map(([id, name]) => (
            <span key={id} className="inline-flex items-center gap-1 rounded-full bg-primary/10 text-primary text-xs font-medium pl-2.5 pr-1 py-0.5">
              {name}
              <button
                type="button" aria-label={`Remove ${name}`}
                onClick={() => { const n = new Map(selected); n.delete(id); onChange(n) }}
                className="rounded-full p-0.5 hover:bg-primary/20"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
          {unnamed > 0 && (
            <span className="inline-flex items-center rounded-full bg-muted text-xs font-medium px-2.5 py-0.5">
              +{unnamed} from a course or group
            </span>
          )}
          <button type="button" onClick={() => onChange(new Map())} className="text-xs text-muted-foreground hover:underline px-1">
            Clear
          </button>
        </div>
      )}

      {(data?.sets.length ?? 0) > 0 && !q && (
        <div className="flex flex-col gap-1">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Add everyone from</p>
          <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
            {data!.sets.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => addSet(s.memberIds)}
                className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs hover:bg-muted"
              >
                <Users className="size-3 text-primary" /> {s.label}
                <span className="text-muted-foreground">({s.memberIds.length})</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
        <Input placeholder="Search people…" value={q} onChange={(e) => setQ(e.target.value)} className="pl-9" />
      </div>

      <div className="flex flex-col gap-0.5 max-h-64 overflow-y-auto">
        {loading && !data ? (
          <div className="flex justify-center py-6"><Loader2 className="size-5 animate-spin text-primary" /></div>
        ) : (data?.contacts ?? []).length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-6">{q ? "Nobody found" : "No contacts yet"}</p>
        ) : (
          data!.contacts.map((c) => (
            <PersonRow
              key={c.id}
              person={c}
              selected={excluded.has(c.id) || selected.has(c.id)}
              disabled={excluded.has(c.id)}
              note={excluded.has(c.id) ? "Already in the group" : undefined}
              onClick={() => toggle(c)}
            />
          ))
        )}
        {data?.partial && !q && (
          <p className="text-xs text-muted-foreground text-center py-2">Search to find more people.</p>
        )}
      </div>
    </div>
  )
}
