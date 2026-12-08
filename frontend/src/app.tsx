import * as Popover from "@radix-ui/react-popover"
import { WorkSelect } from "@/components/ui/work-select"
import { Boxes, CircleHelp, ClipboardList, LogOut, RefreshCw, Search, Settings2, SlidersHorizontal } from "lucide-react"
import { useEffect, useRef, useState, type FormEvent } from "react"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Textarea } from "@/components/ui/textarea"
import { api, runJob, type Detail, type Job, type Queue, type WorkItem } from "./api"


const panelClass = "space-y-4"
const errorText = (error: unknown) => error instanceof Error ? error.message : "操作失败，请重试。"
const time = (date?: string) => date ? new Date(date).toLocaleString("zh-CN") : ""

function Markdown({ value }: { value: string }) {
  return <div className="markdown break-words"><ReactMarkdown remarkPlugins={[remarkGfm]}>{value}</ReactMarkdown></div>
}

function SessionLink({ thread }: { thread?: string }) {
  return thread && /^[0-9a-f-]{36}$/i.test(thread)
    ? <Button asChild variant="outline" size="sm"><a href={`codex://threads/${thread}`}>在 Codex 中打开</a></Button>
    : null
}

function Login({ onLogin }: { onLogin: (queue: Queue) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    setBusy(true)
    setError("")
    try {
      const result = await api<Queue>("login", { ...Object.fromEntries(fields), remember: fields.has("remember") })
      localStorage.setItem("workmate.username", String(fields.get("username") ?? ""))
      onLogin(result)
    } catch (error) {
      setError(errorText(error))
    } finally {
      setBusy(false)
    }
  }
  return <Card className="mx-auto mt-14 max-w-md">
    <CardHeader><CardTitle>连接 Foxhis</CardTitle></CardHeader>
    <CardContent>
      <form onSubmit={submit} className="space-y-4">
        <div className="space-y-2"><Label htmlFor="site">Foxhis 地址</Label><Input id="site" name="site" type="url" defaultValue={localStorage.getItem("workmate.site") || "https://pm.foxhis.com"} required /></div>
        <div className="space-y-2"><Label htmlFor="username">用户名</Label><Input id="username" name="username" autoComplete="username" defaultValue={localStorage.getItem("workmate.username") || ""} required /></div>
        <div className="space-y-2"><Label htmlFor="password">密码</Label><Input id="password" name="password" type="password" autoComplete="current-password" placeholder="使用系统已保存密码可留空" /></div>
        <label className="flex items-center gap-2 text-sm"><input name="remember" type="checkbox" /> 将密码保存到系统凭据库</label>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button className="w-full" disabled={busy} type="submit">{busy ? "正在连接…" : "连接并读取工单"}</Button>
      </form>
    </CardContent>
  </Card>
}

function InterfaceLookup() {
  const [result, setResult] = useState("")
  const [busy, setBusy] = useState(false)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setResult("")
    try {
      const response = await api("interface", Object.fromEntries(new FormData(event.currentTarget)))
      setResult(JSON.stringify(response, null, 2))
    } catch (error) {
      setResult(errorText(error))
    } finally {
      setBusy(false)
    }
  }
  return <details className="rounded-xl border bg-card p-4">
    <summary className="cursor-pointer text-sm font-medium">查询 SLIM 接口</summary>
    <form onSubmit={submit} className="mt-3 grid gap-2 sm:grid-cols-4">
      <Input name="id" aria-label="接口编号" placeholder="接口编号" />
      <Input name="method" aria-label="方法" placeholder="完整方法" />
      <Input name="version" aria-label="版本" placeholder="调用版本" />
      <Button disabled={busy}>查询</Button>
    </form>
    {result && <pre className="mt-3 max-h-80 overflow-auto rounded bg-muted p-3 text-xs">{result}</pre>}
  </details>
}

function projectBinding(site: string, item: WorkItem) {
  const name = item.projects[0]
  if (!name && !item.projectId) return undefined
  const legacy = "workmate.repository:" + JSON.stringify([site, name])
  const key = item.projectId ? "workmate.repositoryById:" + JSON.stringify([site, item.projectId]) : legacy
  return { key, legacy, name: name || item.projectId! }
}

type ProjectBinding = NonNullable<ReturnType<typeof projectBinding>>

function configuredPath(project: ProjectBinding | undefined) {
  return project ? localStorage.getItem(project.key) ?? localStorage.getItem(project.legacy) ?? "" : ""
}

function ProjectSettings({ projects, initial, onSave, onClose }: {
  projects: ProjectBinding[]
  initial?: ProjectBinding
  onSave: () => void
  onClose: () => void
}) {
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null)
  const [key, setKey] = useState(initial?.key ?? projects[0]?.key ?? "")
  const [path, setPath] = useState(configuredPath(initial ?? projects[0]))
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  useEffect(() => { dialog?.showModal() }, [dialog])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError("")
    setSaved(false)
    try {
      const result = await api<{ path: string }>("repository", { repository: path.trim() })
      localStorage.setItem(key, result.path)
      setPath(result.path)
      onSave()
      setSaved(true)
    } catch (error) {
      setError(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  return <dialog ref={setDialog} onClose={onClose} aria-labelledby="project-settings-title"
    className="fixed inset-0 m-auto w-[min(560px,calc(100%-2rem))] rounded-xl border bg-card p-6 text-foreground shadow-xl backdrop:bg-indigo-950/40">
    <h2 id="project-settings-title" className="mb-4 text-lg font-semibold">项目配置</h2>
    <form className="space-y-4" onSubmit={save}>
      <div className="space-y-2"><Label htmlFor="settings-project">项目</Label>
        <WorkSelect id="settings-project" label="项目" value={key} container={dialog}
          disabled={busy || !projects.length} placeholder="暂无可配置的项目"
          options={projects.map(project => ({ value: project.key, label: project.name }))}
          onChange={next => {
            setKey(next)
            setPath(configuredPath(projects.find(project => project.key === next)))
            setError("")
            setSaved(false)
          }} />
      </div>
      <div className="space-y-2"><Label htmlFor="settings-repository">Git 仓库路径</Label>
        <Input id="settings-repository" value={path} onChange={event => { setPath(event.target.value); setSaved(false) }} required disabled={busy || !key} />
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {saved && <p role="status" className="text-sm text-emerald-700">已保存，同项目工单可直接分析。</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={() => dialog?.close()}>关闭</Button>
        <Button type="submit" disabled={busy || !key || !path.trim()}>{busy ? "正在校验…" : "保存项目配置"}</Button>
      </div>
    </form>
  </dialog>
}

function WorkItemDetail({ detail, repository, canConfigure, onConfigure, reload, onError }: {
  detail: Detail
  repository: string
  canConfigure: boolean
  onConfigure: () => void
  reload: () => Promise<void>
  onError: (error: string) => void
}) {
  const [question, setQuestion] = useState("")
  const [requirements, setRequirements] = useState("")
  const [notes, setNotes] = useState("")
  const [busy, setBusy] = useState(false)
  const [thread, setThread] = useState(detail.report?.threadId)
  const [progress, setProgress] = useState("")
  const [image, setImage] = useState<{ name: string; source: string }>()
  const [showResolve, setShowResolve] = useState(false)
  const [showModify, setShowModify] = useState(false)
  const [commitNotice, setCommitNotice] = useState("")
  const report = detail.report

  async function execute(action: Job) {
    setBusy(true)
    setProgress("正在读取最新工单和仓库…")
    onError("")
    try {
      await runJob(action, { id: detail.id, repository, question, requirements, confirmed: action === "modify", reportCompletedAt: report?.completedAt }, event => {
        if (event.type === "thread") setThread(event.threadId)
        if (event.type === "progress" && event.message) setProgress(event.message)
      })
      if (action === "follow-up") setQuestion("")
      if (action === "modify") setShowModify(false)
      await reload()
    } catch (error) {
      onError(errorText(error))
      await reload().catch(() => {})
    } finally {
      setBusy(false)
      setProgress("")
    }
  }

  async function preview(name: string, attachmentUrl: string) {
    onError("")
    try {
      const result = await api<{ image: string }>("image", { id: detail.id, attachmentUrl })
      setImage({ name, source: result.image })
    } catch (error) {
      onError(errorText(error))
    }
  }

  const dueDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai", dateStyle: "short" }).format(new Date())

  async function resolve() {
    setBusy(true)
    onError("")
    try {
      await api("resolve", { id: detail.id, notes, dueDate, confirmed: true })
      setShowResolve(false)
      setCommitNotice("Foxhis 已确认提交。")
      await reload()
    } catch (error) {
      onError(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  return <div className="space-y-5">
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2"><Badge variant="secondary">#{detail.id}</Badge><Badge variant="outline">{detail.status}</Badge><Badge>{detail.progress}</Badge></div>
        <CardTitle className="text-xl">{detail.title}</CardTitle>
        <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
          <span>{detail.projects.join(" / ")}</span>
          <span>{detail.creator && `提单人 ${detail.creator}`}{detail.createdAt && ` · ${detail.createdAt}`}</span>
          <a className="text-primary underline underline-offset-3" href={`${detail.site}/issues/${detail.id}`} target="_blank" rel="noreferrer">打开 Foxhis 工单</a>
        </div>
      </CardHeader>
      <CardContent className={panelClass}>
        <p className="whitespace-pre-wrap text-sm">{detail.description || "暂无工单描述。"}</p>
        {detail.attachments.length > 0 && <div className="flex flex-wrap gap-2">{detail.attachments.map(attachment =>
          /\.(png|jpe?g)$/i.test(attachment.name) || /\.(png|jpe?g)$/i.test(attachment.url)
            ? <Button key={attachment.url} variant="outline" size="sm" onClick={() => void preview(attachment.name, attachment.url)}>{attachment.name}</Button>
            : <Button key={attachment.url} asChild variant="outline" size="sm"><a href={attachment.url} target="_blank" rel="noreferrer">{attachment.name}</a></Button>
        )}</div>}
        {image && <figure className="space-y-2 rounded-md border p-3">
          <div className="flex items-center justify-between gap-2"><figcaption className="text-sm">{image.name}</figcaption><Button variant="ghost" size="sm" onClick={() => setImage(undefined)}>关闭预览</Button></div>
          <img src={image.source} alt={image.name} className="max-h-96 max-w-full rounded object-contain" />
        </figure>}
        {detail.comments.length > 0 && <details className="rounded-md border p-3">
          <summary className="cursor-pointer text-sm font-medium">工单回复（{detail.comments.length}）</summary>
          {detail.comments.map((comment, index) => <div key={index} className="mt-3 border-l-2 border-border pl-3 text-sm"><p className="font-medium">{comment.author} <span className="font-normal text-muted-foreground">{comment.createdAt}</span></p><p className="whitespace-pre-wrap">{comment.content}</p></div>)}
        </details>}
      </CardContent>
    </Card>
    <Card>
      <CardHeader><CardTitle>Codex 排查</CardTitle></CardHeader>
      <CardContent className={panelClass}>
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={busy || !repository} onClick={() => void execute("analyze")}>{report ? "重新分析最新工单" : "用 Codex 分析"}</Button>
          {!repository && (canConfigure
            ? <Button variant="outline" onClick={onConfigure}>为此项目配置仓库</Button>
            : <span className="text-sm text-muted-foreground">此工单缺少项目资料</span>)}
          <SessionLink thread={thread} />
        </div>
        {progress && <p role="status" className="rounded-md bg-muted px-3 py-2 text-sm">{progress}</p>}
        {report && <>
          <p className="border-t pt-3 text-xs text-muted-foreground">更新于 {time(report.completedAt)} {report.model && ` · ${report.model}`}</p>
          <Markdown value={report.markdown} />
          {!!report.timeline?.length && <details className="rounded-md border p-3 text-sm">
            <summary className="cursor-pointer">执行记录</summary>
            <ol className="mt-2 space-y-1 text-muted-foreground">{report.timeline.map((step, index) =>
              <li key={index}>{(step.elapsedMs / 1000).toFixed(1)} 秒 · {step.message}</li>)}</ol>
          </details>}
          {(report.questions ?? []).map((entry, index) => <div key={index} className="rounded-md border p-3 text-sm"><p className="font-semibold">{entry.question}</p><Markdown value={entry.answer} /></div>)}
          <form className="space-y-2" onSubmit={event => { event.preventDefault(); void execute("follow-up") }}>
            <Label htmlFor="question">继续追问</Label>
            <Textarea id="question" value={question} rows={2} maxLength={4000} onChange={event => setQuestion(event.target.value)} />
            <Button size="sm" variant="outline" disabled={busy || !question.trim()}>发送追问</Button>
          </form>
          {showModify ? <div className="space-y-2 rounded-md border p-3">
            <Label htmlFor="requirements">补充修改要求</Label>
            <Textarea id="requirements" value={requirements} maxLength={4000} onChange={event => setRequirements(event.target.value)} />
            <p className="text-sm text-muted-foreground">Codex 将修改此仓库：{repository}</p>
            <div className="flex gap-2"><Button size="sm" disabled={busy || !repository} onClick={() => void execute("modify")}>确认修改</Button><Button size="sm" variant="ghost" disabled={busy} onClick={() => setShowModify(false)}>取消</Button></div>
          </div> : <Button size="sm" variant="secondary" disabled={busy || !repository} onClick={() => setShowModify(true)}>按此报告修改</Button>}
        </>}
      </CardContent>
    </Card>
    {detail.modifications.length > 0 && <Card><CardHeader><CardTitle>修改记录</CardTitle></CardHeader><CardContent className={panelClass}>
      {detail.modifications.map((entry, index) => <details key={index} className="rounded-md border p-3 text-sm" open={index === 0 ? true : undefined}>
        <summary className="cursor-pointer font-medium">{entry.status === "success" || entry.status === "completed" ? "已完成" : entry.status === "failed" ? "失败" : entry.status === "interrupted" ? "已中断" : "进行中"} {time(entry.completedAt)}</summary>
        {entry.requirements && <p className="mt-2 whitespace-pre-wrap">{entry.requirements}</p>}
        {entry.error && <p className="mt-2 text-destructive">{entry.error}</p>}
        {entry.files?.map(file => <p key={file} className="break-all font-mono text-xs">{file}</p>)}
        {(entry.markdown || entry.summary) && <Markdown value={entry.markdown || entry.summary || ""} />}
        <SessionLink thread={entry.threadId} />
      </details>)}
    </CardContent></Card>}
    <Card>
      <CardHeader><CardTitle>提交处理结果</CardTitle></CardHeader>
      <CardContent className={panelClass}>
        {showResolve ? <div className="space-y-3">
          <p className="text-sm">将向 Foxhis 提交计划完成日期 {dueDate}、预估工时 1 小时、完成度 100% 和下方备注。</p>
          <Label htmlFor="notes">备注</Label><Textarea id="notes" value={notes} maxLength={3000} onChange={event => setNotes(event.target.value)} />
          <div className="flex gap-2"><Button size="sm" disabled={busy} onClick={() => void resolve()}>确认提交到 Foxhis</Button><Button variant="ghost" size="sm" disabled={busy} onClick={() => setShowResolve(false)}>取消</Button></div>
        </div> : <Button variant="outline" size="sm" disabled={busy} onClick={() => setShowResolve(true)}>填写处理结果</Button>}
        {commitNotice && <p role="status" className="text-sm">{commitNotice}</p>}
      </CardContent>
    </Card>
  </div>
}

export function App() {
  const [queue, setQueue] = useState<Queue>()
  const [detail, setDetail] = useState<Detail>()
  const [query, setQuery] = useState("")
  const [status, setStatus] = useState("")
  const [project, setProject] = useState("")
  const [progress, setProgress] = useState("")
  const [filterPanel, setFilterPanel] = useState<HTMLDivElement | null>(null)
  const filterCount = [project, status, progress].filter(Boolean).length
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)
  const detailSequence = useRef(0)
  const selectedId = useRef("")
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [, refreshSettings] = useState(0)

  useEffect(() => {
    void api<Queue>("items").then(setQueue).catch(() => {})
  }, [])

  async function open(id: string) {
    selectedId.current = id
    const sequence = ++detailSequence.current
    setError("")
    setLoading(true)
    try {
      const result = await api<Detail>("detail", { id })
      if (sequence !== detailSequence.current) return
      setDetail(result)
      setQueue(current => current && { ...current, items: current.items.map(item => item.id === id ? { ...item, progress: result.progress } : item) })
    } catch (error) {
      if (sequence === detailSequence.current) setError(errorText(error))
    } finally {
      if (sequence === detailSequence.current) setLoading(false)
    }
  }

  useEffect(() => {
    if (queue?.items[0] && !selectedId.current) void open(queue.items[0].id)
  }, [queue])

  const items = queue?.items ?? []
  const projects = new Map<string, ProjectBinding>()
  if (queue) {
    for (const item of items) {
      const project = projectBinding(queue.site, item)
      if (project) projects.set(project.key, project)
    }
  }
  const matchedProjectItem = detail && !detail.projectId && items.find(item => item.projectId && item.projects[0] === detail.projects[0])
  const currentProject = detail ? projectBinding(detail.site, matchedProjectItem || detail) : undefined
  if (currentProject) projects.set(currentProject.key, currentProject)
  const options = (values: string[]) => [...new Set(values)].sort((a, b) => a.localeCompare(b, "zh-CN"))
  const filterOptions = (label: string, values: string[]) => [{ value: "", label }, ...options(values).filter(Boolean).map(value => ({ value, label: value }))]
  const filtered = items.filter(item =>
    (!status || item.status === status) && (!project || item.projects.includes(project)) &&
    (!progress || item.progress === progress) && `${item.id} ${item.title}`.toLowerCase().includes(query.trim().replace(/^#(?=[0-9])/, "").toLowerCase()))
  return <>
    <header className="work-header"><div className="work-header-inner">
      <div className="flex items-center gap-3"><span className="work-mark"><Boxes size={21} aria-hidden /></span><div><p className="text-lg font-semibold tracking-tight">WorkMate</p><p className="text-xs text-indigo-200">Foxhis 工单工作台</p></div></div>
      {queue && <div className="work-actions flex items-center gap-2"><span className="work-online">Foxhis 已连接</span>
        <Button variant="outline" size="sm" onClick={() => setSettingsOpen(true)}><Settings2 aria-hidden />项目配置</Button>
        <Button variant="outline" size="sm" onClick={() => { void api<Queue>("items").then(setQueue).catch(error => setError(errorText(error))) }}><RefreshCw aria-hidden />刷新工单</Button>
        <Button variant="ghost" size="sm" onClick={() => { void api("logout").then(() => {
          setSettingsOpen(false)
          setQueue(undefined)
          setDetail(undefined)
          setStatus("")
          setProject("")
          setProgress("")
          setError("")
          selectedId.current = ""
          detailSequence.current++
        }).catch(error => setError(errorText(error))) }}><LogOut aria-hidden />断开连接</Button>
      </div>}
    </div></header>
    <main className={queue ? "work-main" : "px-4"}>
      {!queue ? <Login onLogin={result => { localStorage.setItem("workmate.site", result.site); setQueue(result) }} /> : <>
        {queue.warning && <p role="status" className="rounded-lg bg-muted p-3 text-sm">{queue.warning}</p>}
        {error && <p role="alert" className="rounded-lg border border-destructive/30 bg-card p-3 text-sm text-destructive">{error}</p>}
        <div className="work-grid">
          <aside className="work-queue">
            <Card className="work-queue-card">
              <CardHeader><div className="flex items-center justify-between gap-2"><CardTitle className="flex items-center gap-2"><ClipboardList size={18} aria-hidden />我的工单</CardTitle><Badge variant="secondary">{filtered.length} / {items.length}</Badge></div></CardHeader>
              <CardContent className="space-y-3">
                <div className="flex items-center gap-2">
                  <form className="relative min-w-0 flex-1" onSubmit={event => {
                    event.preventDefault()
                    const id = query.trim().replace(/^#/, "")
                    if (/^[0-9]{1,20}$/.test(id)) void open(id)
                  }}>
                    <Search className="pointer-events-none absolute top-2.5 left-3 text-muted-foreground" size={16} aria-hidden />
                    <Input className="pl-9" value={query} onChange={event => setQuery(event.target.value)}
                      aria-label="搜索工单" title="输入完整工单号后按 Enter 打开" placeholder="搜索工单号或标题" />
                  </form>
                  <Popover.Root>
                    <Popover.Trigger asChild>
                      <Button variant={filterCount ? "secondary" : "outline"} aria-label="筛选工单">
                        <SlidersHorizontal aria-hidden />筛选{filterCount > 0 && <Badge variant="secondary">{filterCount}</Badge>}
                      </Button>
                    </Popover.Trigger>
                    <Popover.Portal>
                      <Popover.Content ref={setFilterPanel} align="end" sideOffset={8} collisionPadding={12}
                        aria-label="工单筛选" className="work-filter-panel">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold">筛选工单</span>
                          <Button variant="ghost" size="sm" disabled={!filterCount} onClick={() => {
                            setProject("")
                            setStatus("")
                            setProgress("")
                          }}>清空筛选</Button>
                        </div>
                        <WorkSelect label="项目" container={filterPanel} value={project} onChange={setProject} options={filterOptions("所有项目", items.flatMap(item => item.projects))} />
                        <WorkSelect label="Foxhis 状态" container={filterPanel} value={status} onChange={setStatus} options={filterOptions("所有状态", items.map(item => item.status))} />
                        <WorkSelect label="排查进度" container={filterPanel} value={progress} onChange={setProgress} options={filterOptions("所有进度", items.map(item => item.progress))} />
                      </Popover.Content>
                    </Popover.Portal>
                  </Popover.Root>
                </div>
                {loading && <p role="status" className="text-sm text-muted-foreground">正在读取工单…</p>}
                <Table>
                  <TableHeader><TableRow><TableHead>工单</TableHead><TableHead className="w-24">排查进度</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {filtered.map(item => <TableRow key={item.id} data-state={detail?.id === item.id ? "selected" : undefined}>
                      <TableCell className="max-w-80 whitespace-normal">
                        <button className="w-full cursor-pointer rounded text-left font-medium text-primary hover:underline focus-visible:outline-2" onClick={() => void open(item.id)}>{item.title}</button>
                        <p className="mt-1 text-xs text-muted-foreground">#{item.id} · {item.projects.join(" / ")} · {item.status}</p>
                      </TableCell>
                      <TableCell><Badge className="work-status" data-tone={item.progress.includes("失败") || item.progress.includes("中断") ? "red" : item.progress === "待分析" ? "amber" : item.progress === "已有分析" ? "blue" : "green"}>{item.progress}</Badge></TableCell>
                    </TableRow>)}
                    {!filtered.length && <TableRow><TableCell colSpan={2} className="py-8 text-center text-muted-foreground">没有匹配的工单</TableCell></TableRow>}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
            <InterfaceLookup />
          </aside>
          <section className="work-detail" aria-label="工单详情" aria-busy={loading}>
          {detail ? <WorkItemDetail key={detail.id} detail={detail} repository={configuredPath(currentProject)} canConfigure={Boolean(currentProject)} onConfigure={() => setSettingsOpen(true)} reload={async () => { if (selectedId.current === detail.id) await open(detail.id) }} onError={setError} />
            : <Card className="work-empty"><CardContent><CircleHelp size={28} aria-hidden /><p>{loading ? "正在读取工单…" : "选择一张工单，查看详情和分析记录。"}</p></CardContent></Card>}
          </section>
        </div>
      </>}
    </main>
    {queue && settingsOpen && <ProjectSettings projects={[...projects.values()]} initial={currentProject}
      onSave={() => refreshSettings(value => value + 1)} onClose={() => setSettingsOpen(false)} />}
  </>
}

