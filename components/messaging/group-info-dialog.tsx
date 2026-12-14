"use client"

import { useState } from "react"
import { Loader2, LogOut, Pencil, UserMinus, UserPlus, Users } from "lucide-react"
import { toast } from "sonner"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { MAX_GROUP_TITLE_LENGTH, roleName, type ConversationDetail } from "@/lib/messaging-shared"
import { PeoplePicker } from "./people-picker"
import { initials } from "./chat-client"

async function call(url: string, init: RequestInit) {
  const res = await fetch(url, { ...init, headers: { "Content-Type": "application/json" } })
  const d = await res.json().catch(() => ({})) as { message?: string }
  if (!res.ok) throw new Error(d.message ?? "Something went wrong")
}

export function GroupInfoDialog({ open, onClose, conversation, meId, onChanged, onLeft }: {
  open: boolean
  onClose: () => void
  conversation: ConversationDetail
  meId: string
  onChanged: () => void
  onLeft: () => void
}) {
  const [renaming, setRenaming] = useState(false)
  const [title, setTitle] = useState(conversation.title)
  const [adding, setAdding] = useState(false)
  const [toAdd, setToAdd] = useState<Map<string, string>>(new Map())
  const [busy, setBusy] = useState<string | null>(null)
  const base = `/api/messages/conversations/${conversation.id}`

  async function run(key: string, fn: () => Promise<void>, done?: string): Promise<boolean> {
    setBusy(key)
    try {
      await fn()
      if (done) toast.success(done)
      onChanged()
      return true
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Something went wrong")
      return false
    } finally {
      setBusy(null)
    }
  }

  const members = [...conversation.members].sort((a, b) =>
    a.id === meId ? -1 : b.id === meId ? 1 : Number(b.online) - Number(a.online) || a.name.localeCompare(b.name))

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Users className="size-4 text-primary" /> Group details
          </DialogTitle>
        </DialogHeader>

        {/* Name */}
        {renaming ? (
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              void run("rename", () => call(base, { method: "PATCH", body: JSON.stringify({ title }) }), "Group renamed")
                .then((ok) => { if (ok) setRenaming(false) })
            }}
          >
            <Input value={title} onChange={(e) => setTitle(e.target.value.slice(0, MAX_GROUP_TITLE_LENGTH))} autoFocus />
            <Button type="submit" disabled={!title.trim() || busy === "rename"}>
              {busy === "rename" ? <Loader2 className="size-4 animate-spin" /> : "Save"}
            </Button>
          </form>
        ) : (
          <div className="flex items-center justify-between gap-2">
            <p className="text-base font-bold">{conversation.title}</p>
            {conversation.canManage && (
              <Button size="sm" variant="ghost" onClick={() => { setTitle(conversation.title); setRenaming(true) }}>
                <Pencil className="size-3.5 mr-1.5" /> Rename
              </Button>
            )}
          </div>
        )}

        {/* Add people */}
        {conversation.canManage && (
          adding ? (
            <div className="flex flex-col gap-2 rounded-lg border p-3">
              <PeoplePicker selected={toAdd} onChange={setToAdd} exclude={conversation.members.map((m) => m.id)} />
              <div className="flex gap-2">
                <Button
                  className="flex-1"
                  disabled={toAdd.size === 0 || busy === "add"}
                  onClick={() => void run(
                    "add",
                    () => call(`${base}/members`, { method: "POST", body: JSON.stringify({ userIds: [...toAdd.keys()] }) }),
                    `Added ${toAdd.size} ${toAdd.size === 1 ? "person" : "people"}`,
                  ).then((ok) => { if (ok) { setAdding(false); setToAdd(new Map()) } })}
                >
                  {busy === "add" && <Loader2 className="size-4 mr-1.5 animate-spin" />}
                  Add {toAdd.size || ""}
                </Button>
                <Button variant="outline" onClick={() => { setAdding(false); setToAdd(new Map()) }}>Cancel</Button>
              </div>
            </div>
          ) : (
            <Button variant="outline" onClick={() => setAdding(true)}>
              <UserPlus className="size-4 mr-1.5" /> Add people
            </Button>
          )
        )}

        {/* Members */}
        <div className="flex flex-col gap-1">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            {members.length} {members.length === 1 ? "member" : "members"}
          </p>
          {members.map((m) => (
            <div key={m.id} className="flex items-center gap-3 rounded-lg px-2 py-1.5">
              <div className="relative">
                <Avatar className="size-9">
                  <AvatarImage src={m.avatarUrl ?? undefined} />
                  <AvatarFallback className="bg-primary/10 text-primary text-xs font-bold">{initials(m.name)}</AvatarFallback>
                </Avatar>
                {m.online && (
                  <span className="absolute bottom-0 right-0 size-2.5 rounded-full bg-emerald-500 ring-2 ring-popover" aria-label="Online now" />
                )}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold truncate">{m.id === meId ? `${m.name} (you)` : m.name}</p>
                <p className="text-xs text-muted-foreground">{roleName(m.role)}{m.online ? " · online now" : ""}</p>
              </div>
              {m.isAdmin && <Badge variant="secondary" className="text-[10px]">Group admin</Badge>}
              {conversation.canManage && m.id !== meId && (
                <Button
                  size="icon" variant="ghost" className="size-8 text-muted-foreground hover:text-rose-600"
                  aria-label={`Remove ${m.name}`} title={`Remove ${m.name}`}
                  disabled={busy === `rm-${m.id}`}
                  onClick={() => {
                    if (!window.confirm(`Remove ${m.name} from the group?`)) return
                    void run(`rm-${m.id}`, () => call(`${base}/members/${m.id}`, { method: "DELETE" }), `${m.name} removed`)
                  }}
                >
                  {busy === `rm-${m.id}` ? <Loader2 className="size-4 animate-spin" /> : <UserMinus className="size-4" />}
                </Button>
              )}
            </div>
          ))}
        </div>

        <Button
          variant="outline"
          className="text-rose-600 hover:text-rose-700"
          disabled={busy === "leave"}
          onClick={() => {
            if (!window.confirm("Leave this group? You won't see its messages any more.")) return
            setBusy("leave")
            call(`${base}/members/${meId}`, { method: "DELETE" })
              .then(() => { toast.success("You left the group"); onLeft() })
              .catch((e: Error) => toast.error(e.message))
              .finally(() => setBusy(null))
          }}
        >
          <LogOut className="size-4 mr-1.5" /> Leave group
        </Button>
      </DialogContent>
    </Dialog>
  )
}
