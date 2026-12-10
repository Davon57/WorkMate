import { ArrowLeft, Plus, UsersRound, X } from "lucide-react"
import { useEffect, useRef, useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { WorkSelect } from "@/components/ui/work-select"
import { api, type Role } from "./api"

type UserAccess = { username: string; role: Role; enabled: boolean }
type EditableUser = UserAccess & { role: Exclude<Role, "admin"> }
type Draft = EditableUser & { editing: boolean }

const roles = { admin: "管理员", developer: "开发", qa: "测试" }
const roleOptions = [
  { value: "qa", label: roles.qa },
  { value: "developer", label: roles.developer },
]
const errorText = (error: unknown) => error instanceof Error ? error.message : "操作失败，请重试。"

export function UserManagement() {
  const [users, setUsers] = useState<UserAccess[]>()
  const [draft, setDraft] = useState<Draft>()
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState("")
  const [saveError, setSaveError] = useState("")
  const [notice, setNotice] = useState("")
  const dialog = useRef<HTMLDialogElement>(null)
  const editorOpen = Boolean(draft)

  useEffect(() => {
    document.title = "用户管理 · WorkMate"
    let current = true
    void api<UserAccess[]>("users").then(result => {
      if (current) setUsers(result)
    }).catch(error => {
      if (current) setLoadError(errorText(error))
    })
    return () => { current = false }
  }, [])

  useEffect(() => {
    if (editorOpen && !dialog.current?.open) dialog.current?.showModal()
    if (!editorOpen && dialog.current?.open) dialog.current.close()
  }, [editorOpen])

  function edit(user?: EditableUser) {
    setSaveError("")
    setNotice("")
    setDraft(user ? { ...user, editing: true } : { username: "", role: "qa", enabled: true, editing: false })
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft || busy) return
    const { editing, role, enabled } = draft
    const username = draft.username.trim()
    if (!username) {
      setSaveError("请输入 Foxhis 登录名。")
      return
    }
    if (!editing && users?.some(user => user.username.toLowerCase() === username.toLowerCase())) {
      setSaveError("该账号已存在，请从列表编辑。")
      return
    }
    setBusy(true)
    setSaveError("")
    try {
      setUsers(await api<UserAccess[]>("users/save", { username, role, enabled }))
      setDraft(undefined)
      setNotice(`已保存 ${username} 的访问权限。`)
    } catch (error) {
      setSaveError(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="min-h-screen">
      <header className="work-header">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-5 py-3.5">
          <div className="flex items-center gap-3">
            <span className="work-mark"><UsersRound size={20} aria-hidden /></span>
            <span className="text-lg font-semibold">WorkMate</span>
          </div>
          <Button asChild variant="ghost" size="sm" className="hover:bg-white/15 hover:text-white">
            <a href="/"><ArrowLeft aria-hidden />返回工单工作台</a>
          </Button>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-5 py-8 sm:py-12">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">用户管理</h1>
            <p className="mt-2 text-sm text-muted-foreground">分配角色并管理 Foxhis 账号的 WorkMate 访问权限。</p>
          </div>
          <Button onClick={() => edit()} disabled={!users}><Plus aria-hidden />添加账号</Button>
        </div>
        {notice && <p role="status" className="mb-4 rounded-lg border bg-card px-4 py-3 text-sm">{notice}</p>}
        {loadError && <p role="alert" className="rounded-lg border border-destructive/30 bg-card px-4 py-3 text-sm text-destructive">{loadError}</p>}
        {!users && !loadError && <p role="status" className="text-sm text-muted-foreground">正在读取账号…</p>}
        {users && (
          <div className="overflow-hidden rounded-xl border bg-card shadow-sm">
            <Table>
              <TableHeader className="bg-background">
                <TableRow>
                  <TableHead className="w-1/2 pl-4 sm:pl-6">Foxhis 登录名</TableHead>
                  <TableHead>角色</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead className="pr-4 text-right sm:pr-6">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>{users.map(user => {
                const { role } = user
                return <TableRow key={user.username}>
                  <TableCell className="min-w-32 py-3.5 pl-4 font-medium break-all whitespace-normal sm:pl-6">{user.username}</TableCell>
                  <TableCell>{roles[role]}</TableCell>
                  <TableCell>
                    <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-xs ${user.enabled ? "bg-emerald-50 text-emerald-800" : "bg-slate-100 text-slate-600"}`}>
                      <span className="size-1.5 rounded-full bg-current" aria-hidden />{user.enabled ? "已启用" : "已停用"}
                    </span>
                  </TableCell>
                  <TableCell className="pr-4 text-right sm:pr-6">
                    {role === "admin" ? <span className="text-xs text-muted-foreground">初始管理员</span> : (
                      <Button variant="ghost" size="sm" aria-label={`编辑 ${user.username}`}
                        onClick={() => edit({ ...user, role })}>编辑</Button>
                    )}
                  </TableCell>
                </TableRow>
              })}</TableBody>
            </Table>
          </div>
        )}
      </main>
      <dialog ref={dialog} aria-labelledby="access-editor-title"
        className="m-auto max-h-[calc(100%-2rem)] w-[calc(100%-2rem)] max-w-md overflow-visible rounded-xl border bg-card p-0 text-foreground shadow-xl backdrop:bg-slate-950/40"
        onCancel={event => {
          event.preventDefault()
          if (!busy) setDraft(undefined)
        }}>
        {draft && (
          <form onSubmit={save}>
            <div className="flex items-center justify-between gap-3 border-b px-5 py-4">
              <h2 id="access-editor-title" className="text-lg font-semibold">{draft.editing ? "编辑账号" : "添加账号"}</h2>
              <Button type="button" variant="ghost" size="icon-sm" aria-label="关闭" disabled={busy}
                onClick={() => setDraft(undefined)}><X aria-hidden /></Button>
            </div>
            <div className="space-y-4 p-5">
              <div className="space-y-2">
                <Label htmlFor="access-username">Foxhis 登录名</Label>
                <Input id="access-username" value={draft.username} readOnly={draft.editing} disabled={busy}
                  maxLength={190} required onChange={event => setDraft({ ...draft, username: event.target.value })} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="access-role">角色</Label>
                <WorkSelect id="access-role" label="角色" options={roleOptions} value={draft.role} disabled={busy}
                  container={dialog.current} onChange={value => setDraft({ ...draft, role: value === "qa" ? "qa" : "developer" })} />
              </div>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={draft.enabled} disabled={busy}
                  onChange={event => setDraft({ ...draft, enabled: event.target.checked })} />
                允许登录
              </label>
              {saveError && <p role="alert" className="text-sm text-destructive">{saveError}</p>}
            </div>
            <div className="flex justify-end gap-2 border-t px-5 py-4">
              <Button type="button" variant="outline" disabled={busy} onClick={() => setDraft(undefined)}>取消</Button>
              <Button type="submit" disabled={busy}>{busy ? "正在保存…" : "保存账号"}</Button>
            </div>
          </form>
        )}
      </dialog>
    </div>
  )
}
