import { ArrowLeft, FolderGit2, Plus } from "lucide-react"
import { useEffect, useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { api } from "./api"

type Project = { name: string; url: string; branch: string | null; username: string | null; enabled: boolean }
type Draft = { name: string; url: string; branch: string; username: string; enabled: boolean; editing: boolean }
const endpoint = "admin/qa-projects"
const blank: Draft = { name: "", url: "", branch: "", username: "", enabled: true, editing: false }
const errorText = (error: unknown) => error instanceof Error ? error.message : "操作失败，请重试。"

export function ProjectManagement() {
  const [projects, setProjects] = useState<Project[]>()
  const [draft, setDraft] = useState<Draft>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [commit, setCommit] = useState("")

  useEffect(() => {
    document.title = "测试项目 · WorkMate"
    let current = true
    void api<Project[]>(endpoint).then(result => {
      if (current) setProjects(result)
    }).catch(error => { if (current) setError(errorText(error)) })
    return () => { current = false }
  }, [])

  function openEditor(project?: Project) {
    setDraft(project ? { ...project, username: project.username ?? "", branch: project.branch ?? "", editing: true } : blank)
    setCommit("")
    setError("")
    setNotice("")
  }

  function updateDraft(update: Partial<Draft>) {
    setDraft(current => current && { ...current, ...update })
    setCommit("")
    setError("")
  }

  async function checkConnection() {
    if (!draft || busy) return
    setBusy(true)
    setError("")
    setCommit("")
    try {
      const { url, branch, username } = draft
      const result = await api<{ commit: string }>(`${endpoint}/check`, { url, branch, username })
      setCommit(result.commit)
    } catch (error) {
      setError(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft || busy) return
    setBusy(true)
    setError("")
    try {
      setProjects(await api<Project[]>(`${endpoint}/save`, draft))
      setDraft(undefined)
      setNotice(`已保存 ${draft.name}。`)
    } catch (error) {
      setError(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  async function toggle(project: Project) {
    setBusy(true)
    setError("")
    setNotice("")
    try {
      setProjects(await api<Project[]>(`${endpoint}/status`, { name: project.name, enabled: !project.enabled }))
      setNotice(`${project.name} 已${project.enabled ? "停用" : "启用"}。`)
    } catch (error) {
      setError(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="min-h-screen">
      <header className="work-header">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-5 py-3.5">
          <div className="flex items-center gap-3">
            <span className="work-mark"><FolderGit2 size={20} aria-hidden /></span>
            <span className="text-lg font-semibold">WorkMate</span>
          </div>
          <Button asChild variant="ghost" size="sm" className="hover:bg-white/15 hover:text-white">
            <a href="/"><ArrowLeft aria-hidden />返回工单工作台</a>
          </Button>
        </div>
      </header>
      <main className="mx-auto max-w-5xl space-y-5 px-5 py-8 sm:py-12">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">测试项目</h1>
            <p className="mt-2 text-sm text-muted-foreground">配置测试人员可选择的项目及其 Git 仓库。</p>
          </div>
          <Button disabled={!projects || !!draft || busy} onClick={() => openEditor()}><Plus aria-hidden />添加项目</Button>
        </div>
        {draft && <form onSubmit={save} aria-label={draft.editing ? "编辑项目" : "添加项目"}
          className="space-y-4 rounded-xl border bg-card p-5 shadow-sm">
          <h2 className="font-semibold">{draft.editing ? "编辑项目" : "添加项目"}</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="qa-repo-name">项目名称</Label>
              <Input id="qa-repo-name" required maxLength={120} value={draft.name} readOnly={draft.editing} disabled={busy}
                onChange={event => updateDraft({ name: event.target.value })} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="qa-repo-branch">分支</Label>
              <Input id="qa-repo-branch" required maxLength={250} placeholder="例如 dev" value={draft.branch} disabled={busy}
                onChange={event => updateDraft({ branch: event.target.value })} />
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="qa-repo-url">Git 仓库地址</Label>
              <Input id="qa-repo-url" required maxLength={2048} type="url" placeholder="https://git.example.com/team/repo.git"
                value={draft.url} disabled={busy} onChange={event => updateDraft({ url: event.target.value })} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="qa-repo-username">Git 用户名（可选）</Label>
              <Input id="qa-repo-username" maxLength={190} value={draft.username} disabled={busy}
                onChange={event => updateDraft({ username: event.target.value })} />
              <p className="text-xs text-muted-foreground">私有仓库使用服务器 Git 凭据，SSH 地址可留空。</p>
            </div>
            <label className="flex items-center gap-2 self-center text-sm">
              <input type="checkbox" checked={draft.enabled} disabled={busy}
                onChange={event => updateDraft({ enabled: event.target.checked })} />开放给测试人员
            </label>
          </div>
          {commit && <p role="status" className="break-all text-sm text-emerald-800">连接成功，分支提交 {commit}</p>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>保存项目</Button>
            <Button type="button" variant="outline" disabled={busy || !draft.url.trim() || !draft.branch.trim()}
              onClick={() => void checkConnection()}>测试连接</Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => { setDraft(undefined); setError("") }}>取消</Button>
          </div>
        </form>}
        {notice && <p role="status" className="text-sm">{notice}</p>}
        {!draft && error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {!projects && !error && <p role="status" className="text-sm text-muted-foreground">正在读取项目…</p>}
        {projects && <div className="overflow-hidden rounded-xl border bg-card shadow-sm">
          <Table>
            <TableHeader className="bg-background"><TableRow>
              <TableHead className="pl-4">项目</TableHead><TableHead>Git 仓库</TableHead><TableHead>分支</TableHead>
              <TableHead>状态</TableHead><TableHead className="pr-4 text-right">操作</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {projects.length === 0 && <TableRow><TableCell colSpan={5} className="p-5 text-center text-muted-foreground">暂无项目</TableCell></TableRow>}
              {projects.map(project => <TableRow key={project.name}>
                <TableCell className="pl-4 font-medium">{project.name}</TableCell>
                <TableCell className="max-w-72 truncate" title={project.url}>{project.url}</TableCell>
                <TableCell>{project.branch ?? "本地仓库"}</TableCell>
                <TableCell><span className={`rounded-full px-2 py-1 text-xs ${project.enabled ? "bg-emerald-50 text-emerald-800" : "bg-slate-100 text-slate-600"}`}>
                  {project.enabled ? "已启用" : "已停用"}
                </span></TableCell>
                <TableCell className="pr-4 text-right">
                  <Button size="sm" variant="ghost" disabled={busy || !!draft} onClick={() => openEditor(project)}>编辑</Button>
                  <Button size="sm" variant="ghost" disabled={busy || !!draft} onClick={() => void toggle(project)}>{project.enabled ? "停用" : "启用"}</Button>
                </TableCell>
              </TableRow>)}
            </TableBody>
          </Table>
        </div>}
      </main>
    </div>
  )
}
