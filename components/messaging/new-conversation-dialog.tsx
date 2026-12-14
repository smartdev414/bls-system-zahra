"use client"

import { useState } from "react"
import { Loader2, MessageSquarePlus, Search, User, Users } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
import { MAX_GROUP_TITLE_LENGTH } from "@/lib/messaging-shared"
import { PeoplePicker, PersonRow, useContacts } from "./people-picker"

export function NewConversationDialog({ open, onClose, onCreated }: {
  open: boolean
  onClose: () => void
  onCreated: (conversationId: string) => void
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <MessageSquarePlus className="size-4 text-primary" /> New message
          </DialogTitle>
        </DialogHeader>
        {open && <Body onCreated={onCreated} />}
      </DialogContent>
    </Dialog>
  )
}

function Body({ onCreated }: { onCreated: (id: string) => void }) {
  const [mode, setMode] = useState<"person" | "group">("person")
  const [q, setQ] = useState("")
  const [busy, setBusy] = useState(false)
  const [title, setTitle] = useState("")
  const [selected, setSelected] = useState<Map<string, string>>(new Map())
  const { data, loading } = useContacts(q.trim(), mode === "person")
  const canGroup = data?.canCreateGroups ?? false

  async function create(body: object) {
    setBusy(true)
    try {
      const res = await fetch("/api/messages/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      const d = await res.json().catch(() => ({})) as { conversation?: { id: string }; message?: string }
      if (!res.ok || !d.conversation) throw new Error(d.message ?? "Could not start the conversation")
      onCreated(d.conversation.id)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not start the conversation")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {canGroup && (
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1" role="tablist">
          {([["person", "One person", User], ["group", "Group", Users]] as const).map(([m, label, Icon]) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              onClick={() => setMode(m)}
              className={cn(
                "flex items-center justify-center gap-1.5 rounded-md py-1.5 text-sm font-medium transition-colors",
                mode === m ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="size-4" /> {label}
            </button>
          ))}
        </div>
      )}

      {mode === "person" ? (
        <>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
            <Input placeholder="Search people…" value={q} onChange={(e) => setQ(e.target.value)} className="pl-9" autoFocus />
          </div>
          <div className="flex flex-col gap-0.5 max-h-80 overflow-y-auto">
            {loading && !data ? (
              <div className="flex justify-center py-6"><Loader2 className="size-5 animate-spin text-primary" /></div>
            ) : (data?.contacts ?? []).length === 0 ? (
              <div className="flex flex-col items-center gap-2 py-8 text-center">
                <Users className="size-8 text-muted-foreground" />
                <p className="text-sm text-muted-foreground">{q ? "Nobody found" : "No contacts available yet"}</p>
              </div>
            ) : (
              data!.contacts.map((c) => (
                <PersonRow key={c.id} person={c} disabled={busy} onClick={() => void create({ recipientId: c.id })} />
              ))
            )}
            {data?.partial && !q && <p className="text-xs text-muted-foreground text-center py-2">Search to find more people.</p>}
          </div>
        </>
      ) : (
        <>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="group-title">Group name</Label>
            <Input
              id="group-title"
              value={title}
              onChange={(e) => setTitle(e.target.value.slice(0, MAX_GROUP_TITLE_LENGTH))}
              placeholder="e.g. Level 2 — Tuesday evening"
              autoFocus
            />
          </div>
          <PeoplePicker selected={selected} onChange={setSelected} />
          <Button
            disabled={busy || !title.trim() || selected.size === 0}
            onClick={() => void create({ type: "GROUP", title: title.trim(), memberIds: [...selected.keys()] })}
          >
            {busy && <Loader2 className="size-4 mr-1.5 animate-spin" />}
            Create group{selected.size ? ` with ${selected.size} ${selected.size === 1 ? "person" : "people"}` : ""}
          </Button>
        </>
      )}
    </div>
  )
}
