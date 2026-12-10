import * as Popover from "@radix-ui/react-popover"
import { WorkSelect } from "@/components/ui/work-select"
import { ArrowUp, ArrowUpRight, Boxes, CircleHelp, ClipboardCheck, ClipboardList, FilePenLine, FolderGit2, LoaderCircle, LogOut, RefreshCw, Search, Settings2, SlidersHorizontal, UsersRound } from "lucide-react"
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
import { api, runJob, type Detail, type ExecutionStep, type Job, type Queue, type Report, type Session, type WorkItem } from "./api"


const panelClass = "space-y-4"
const errorText = (error: unknown) => error instanceof Error ? error.message : "操作失败，请重试。"
const time = (date?: string) => date ? new Date(date).toLocaleString("zh-CN") : ""

function Markdown({ value }: { value: string }) {
  return <div className="markdown break-words"><ReactMarkdown remarkPlugins={[remarkGfm]}>{value}</ReactMarkdown></div>
}

function SessionLink({ thread }: { thread?: string }) {
  if (!thread || !/^[0-9a-f-]{36}$/i.test(thread)) return null
  const href = `codex://threads/${thread}`
  return <Button asChild variant="ghost" size="sm" className="rounded-lg text-muted-foreground"><a href={href}>在 Codex 中打开<ArrowUpRight aria-hidden /></a></Button>
}

function Login({ onLogin }: { onLogin: (session: Session) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    setBusy(true)
    setError("")
    try {
      const result = await api<Session>("login", Object.fromEntries(fields))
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
        <div className="space-y-2"><Label htmlFor="password">密码</Label><Input id="password" name="password" type="password" autoComplete="current-password" required /></div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button className="w-full" disabled={busy} type="submit">{busy ? "正在登录…" : "登录 WorkMate"}</Button>
      </form>
    </CardContent>
  </Card>
}

type InterfaceField = {
  name: string
  required: boolean
  type: string
  description: string
  example?: string
}

type InterfaceDefinition = {
  issueId: string
  url: string
  project: string
  id: string
  name: string
  title?: string
  version: string
  implementationVersion: string
  description: string
  requestNotes?: string
  responseNotes?: string
  requestFields: InterfaceField[]
  responseFields: InterfaceField[]
}

const lookupMessage = {
  matched: "",
  not_found: "当前平台没有找到匹配的接口，请核对平台、编号或完整方法名。",
  version_unknown: "",
  version_mismatch: "没有找到指定版本，下方是目录中已有的版本。",
  method_mismatch: "接口编号和方法名不一致，请核对下方文档。",
  ambiguous: "找到多份定义，请按来源和版本选择。",
}

type InterfaceResult = {
  status: keyof typeof lookupMessage
  definitions: InterfaceDefinition[]
  candidates: InterfaceDefinition[]
}

function InterfaceFields({ fields, notes }: { fields: InterfaceField[]; notes?: string }) {
  const hasExamples = fields.some(field => field.example)
  return <section className="space-y-3">
    {notes && <p className="whitespace-pre-wrap text-sm text-muted-foreground">{notes}</p>}
    {fields.length ? <div className="overflow-hidden rounded-lg border"><Table>
      <TableHeader className="bg-muted"><TableRow>{["字段", "类型", "必填", "说明", ...(hasExamples ? ["示例"] : [])].map(label => <TableHead key={label}>{label}</TableHead>)}</TableRow></TableHeader>
      <TableBody>{fields.map((field, index) => <TableRow key={index}>
        <TableCell className="align-top"><code className="font-semibold text-foreground">{field.name}</code></TableCell>
        <TableCell className="align-top text-muted-foreground">{field.type || "—"}</TableCell>
        <TableCell className="align-top text-sm">{field.required
          ? <span className="font-medium text-primary">是</span>
          : <span className="text-muted-foreground">否</span>}</TableCell>
        <TableCell className="min-w-32 whitespace-normal">{field.description || "—"}</TableCell>
        {hasExamples && <TableCell className="max-w-48 whitespace-pre-wrap break-words font-mono text-xs">{field.example}</TableCell>}
      </TableRow>)}</TableBody>
    </Table></div> : <p className="rounded-lg border p-4 text-sm text-muted-foreground">原文未列出字段。</p>}
  </section>
}

function InterfaceLookup({ onClose }: { onClose: () => void }) {
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null)
  const [platform, setPlatform] = useState("xop")
  const [section, setSection] = useState<"request" | "response">("request")
  const [result, setResult] = useState<InterfaceResult>()
  const [selected, setSelected] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  useEffect(() => { dialog?.showModal() }, [dialog])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const query = String(fields.get("query") ?? "").trim()
    if (!query) return
    setBusy(true)
    setResult(undefined)
    setError("")
    try {
      const identifier = /^[a-z]+\d+$/i.test(query)
      const response = await api<InterfaceResult>("interface", {
        id: identifier ? query.toUpperCase() : "", method: identifier ? "" : query,
        platform,
        version: String(fields.get("version") ?? "").trim(),
      })
      setResult(response)
      setSection("request")
      setSelected(response.definitions[0]?.issueId ?? response.candidates[0]?.issueId ?? "")
    } catch (error) {
      setError(errorText(error))
    } finally {
      setBusy(false)
    }
  }
  const candidates = result?.candidates ?? []
  const definition = candidates.find(item => item.issueId === selected)
  const sourceTitle = definition?.title ?? ""
  const title = definition && sourceTitle.toLowerCase().startsWith(definition.id.toLowerCase())
    ? sourceTitle.slice(definition.id.length).trim()
    : sourceTitle
  return <dialog ref={setDialog} onClose={onClose} aria-labelledby="xop-title"
    className="fixed inset-0 m-auto h-[min(760px,calc(100dvh-2rem))] max-h-none w-[min(960px,calc(100%-2rem))] max-w-none overflow-hidden rounded-xl border bg-card p-0 text-foreground shadow-xl backdrop:bg-indigo-950/40">
    <div className="flex h-full flex-col">
    <div className="shrink-0 border-b px-4 py-4 sm:px-6">
    <div className="flex items-center justify-between gap-3">
      <h2 id="xop-title" className="text-lg font-semibold">XOP / MXOP 接口查询</h2>
      <Button variant="outline" size="sm" onClick={() => dialog?.close()}>关闭</Button>
    </div>
    <form onSubmit={submit} className="mt-4 grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-[7rem_minmax(0,1fr)_9rem_auto]">
      <div className="grid gap-2"><Label htmlFor="xop-platform">平台</Label>
        <WorkSelect id="xop-platform" label="平台" value={platform} container={dialog} disabled={busy}
          options={[{ value: "xop", label: "XOP" }, { value: "mxop", label: "MXOP" }]}
          onChange={value => { setPlatform(value); setResult(undefined); setError("") }} /></div>
      <div className="grid gap-2"><Label htmlFor="xop-query">接口编号或完整方法名</Label>
        <Input id="xop-query" name="query" placeholder="例如 R0036 或 xmsopen.reservation.checkout" required autoFocus /></div>
      <div className="grid gap-2"><Label htmlFor="xop-version">调用版本（选填）</Label>
        <Input id="xop-version" name="version" placeholder="例如 1.0.0" /></div>
      <Button disabled={busy}>{busy ? "查询中…" : "查询"}</Button>
    </form>
    </div>
    <div className="min-h-0 flex-1 overflow-auto px-4 py-5 sm:px-6">
    {error && <p role="alert" className="rounded-lg border p-4 text-sm text-destructive">{error}</p>}
    {result && lookupMessage[result.status] && <p role="status" className="mb-4 rounded-lg bg-muted p-3 text-sm">{lookupMessage[result.status]}</p>}
    {!result && !error && <div className="grid h-full place-items-center text-center text-sm text-muted-foreground">
      <div role="status"><Search className="mx-auto mb-3 text-primary" size={24} aria-hidden />
        {busy ? "正在查询接口文档…" : "输入接口编号或完整方法名开始查询。"}</div>
    </div>}
    {candidates.length > 1 && <div className="mb-4 max-w-lg space-y-2">
      <Label htmlFor="xop-definition">版本与来源</Label>
      <WorkSelect id="xop-definition" label="版本与来源" value={selected} container={dialog}
        options={candidates.map(item => ({ value: item.issueId, label: `${item.id} · ${item.version} · ${item.project || "Foxhis"} #${item.issueId}` }))}
        onChange={value => { setSelected(value); setSection("request") }} />
    </div>}
    {definition && <article className="space-y-4">
      <div className="space-y-3 rounded-xl border bg-muted/45 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><Badge>{definition.id}</Badge><span>v{definition.version}</span><span>{definition.project}</span></div>
          <h3 className="break-words text-lg font-semibold">{title || definition.description || definition.name}</h3>
          {(title || definition.description) && <code className="mt-1 block break-all text-sm text-muted-foreground">{definition.name}</code>}
        </div>
        <a className="text-sm text-primary underline" href={definition.url} target="_blank" rel="noreferrer">查看 Foxhis 原文</a>
      </div>
      {definition.description && title && definition.description !== title && <p className="whitespace-pre-wrap text-sm">{definition.description}</p>}
      {definition.implementationVersion && <p className="text-xs text-muted-foreground">实现版本 {definition.implementationVersion}</p>}
      </div>
      <div className="flex gap-1 border-b" role="group" aria-label="接口文档章节">
        <Button variant={section === "request" ? "secondary" : "ghost"} size="sm" aria-pressed={section === "request"} onClick={() => setSection("request")}>请求参数 ({definition.requestFields.length})</Button>
        <Button variant={section === "response" ? "secondary" : "ghost"} size="sm" aria-pressed={section === "response"} onClick={() => setSection("response")}>响应结果 ({definition.responseFields.length})</Button>
      </div>
      {section === "request"
        ? <InterfaceFields fields={definition.requestFields} notes={definition.requestNotes} />
        : <InterfaceFields fields={definition.responseFields} notes={definition.responseNotes} />}
    </article>}
    </div>
    </div>
  </dialog>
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
  useEffect(() => { dialog?.showModal() }, [dialog])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError("")
    try {
      const result = await api<{ path: string }>("repository", { repository: path.trim() })
      localStorage.setItem(key, result.path)
      onSave()
      dialog?.close()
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
          }} />
      </div>
      <div className="space-y-2"><Label htmlFor="settings-repository">Git 仓库路径</Label>
        <Input id="settings-repository" value={path} onChange={event => setPath(event.target.value)} required disabled={busy || !key} />
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={() => dialog?.close()}>关闭</Button>
        <Button type="submit" disabled={busy || !key || !path.trim()}>{busy ? "正在校验…" : "保存项目配置"}</Button>
      </div>
    </form>
  </dialog>
}

const isPreviewable = ({ name, url }: Detail["attachments"][number]) =>
  /\.(png|jpe?g)$/i.test(name) || /\.(png|jpe?g)$/i.test(url)

function ImagePreview({ id, attachments, initialUrl, onClose }: {
  id: string; attachments: Detail["attachments"]; initialUrl: string; onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const picture = useRef<HTMLImageElement>(null)
  const [url, setUrl] = useState(initialUrl)
  const [source, setSource] = useState("")
  const [error, setError] = useState("")
  const [width, setWidth] = useState(0)
  const [zoom, setZoom] = useState<number>()
  const name = attachments.find(attachment => attachment.url === url)?.name ?? "图片预览"
  useEffect(() => { dialog.current?.showModal() }, [])
  useEffect(() => {
    let active = true
    void api<{ image: string }>("image", { id, attachmentUrl: url }).then(result => {
      if (active) setSource(result.image)
    }).catch(error => {
      if (active) setError(errorText(error))
    })
    return () => { active = false }
  }, [id, url])

  function selectImage(next: string) {
    if (next === url) return
    setSource("")
    setError("")
    setWidth(0)
    setZoom(undefined)
    setUrl(next)
  }

  function scale(factor: number) {
    const current = zoom ?? (picture.current ? picture.current.clientWidth / width : 1)
    setZoom(Math.max(0.05, Math.min(4, current * factor)))
  }

  return <dialog ref={dialog} onClose={onClose} aria-labelledby="preview-title"
    className="fixed inset-0 m-auto h-[calc(100dvh-2rem)] max-h-none w-[calc(100%-2rem)] max-w-none overflow-hidden rounded-xl border bg-card p-0 text-foreground shadow-xl backdrop:bg-indigo-950/60">
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
        <h2 id="preview-title" className="min-w-0 break-all text-sm font-medium">{name}</h2>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" disabled={!width} onClick={() => scale(1 / 1.25)}>缩小</Button>
          <Button variant="outline" size="sm" disabled={!width || zoom === 4} onClick={() => scale(1.25)}>放大</Button>
          <Button variant="outline" size="sm" disabled={!width} aria-pressed={zoom === undefined} onClick={() => setZoom(undefined)}>适应窗口</Button>
          <Button variant="outline" size="sm" disabled={!width} aria-pressed={zoom === 1} onClick={() => setZoom(1)}>原始尺寸</Button>
          {zoom !== undefined && <span className="text-sm tabular-nums text-muted-foreground">{Math.round(zoom * 100)}%</span>}
          <Button variant="ghost" size="sm" onClick={() => dialog.current?.close()}>关闭预览</Button>
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
      <div key={url} className="min-h-0 min-w-0 flex-1 overflow-auto bg-muted/50">
        {source ? <div className={zoom === undefined ? "grid h-full place-items-center p-3" : "grid min-h-full min-w-full w-max place-items-center p-3"}>
          <img ref={picture} src={source} alt={name} onLoad={event => setWidth(event.currentTarget.naturalWidth)}
            className={zoom === undefined ? "h-auto max-h-full w-auto max-w-full object-contain" : "h-auto max-w-none"}
            style={zoom === undefined || !width ? undefined : { width: width * zoom }} />
        </div> : <div className="grid h-full place-items-center p-4 text-sm text-muted-foreground">
          {error ? <p role="alert" className="text-destructive">{error}</p> : <p role="status">正在加载图片…</p>}
        </div>}
      </div>
      {attachments.length > 1 && <aside aria-label="图片列表" className="shrink-0 border-t p-3 sm:w-48 sm:overflow-y-auto sm:border-l sm:border-t-0">
        <h3 className="mb-2 text-sm font-medium">图片（{attachments.length}）</h3>
        <div className="flex gap-2 overflow-x-auto sm:flex-col">
          {attachments.map(attachment => <Button key={attachment.url} size="sm" variant={url === attachment.url ? "secondary" : "outline"}
            aria-pressed={url === attachment.url} title={attachment.name} className="max-w-44 justify-start sm:w-full"
            onClick={() => selectImage(attachment.url)}><span className="truncate">{attachment.name}</span></Button>)}
        </div>
      </aside>}
      </div>
    </div>
  </dialog>
}

function isInternalCommandStep(step: Pick<ExecutionStep, "message" | "outcome">) {
  return step.outcome === "no_match" || step.message === "仓库搜索无匹配" ||
    step.message.startsWith("仓库命令执行失败") || step.message === "PowerShell 命令语法错误"
}

function hasVisibleExecutionDetail(step: ExecutionStep) {
  return Boolean(step.detail || step.outcome) && !isInternalCommandStep(step)
}

function ExecutionRecord({ steps, duration, live }: { steps: ExecutionStep[]; duration?: number; live?: boolean }) {
  const useful = steps.filter(hasVisibleExecutionDetail)
  const warnings = useful.filter(step => step.outcome === "warning").length
  return <details open={live || undefined} className="rounded-lg border text-sm">
    <summary className="cursor-pointer px-4 py-3 font-medium">
      {live ? "本次执行记录" : "执行记录"}
      {duration !== undefined && <span className="ml-2 font-normal text-muted-foreground">耗时 {(duration / 1000).toFixed(1)} 秒</span>}
      {warnings > 0 && <span className="ml-2 text-destructive">{warnings} 项需关注</span>}
    </summary>
    {useful.length ? <ol className="max-h-80 divide-y overflow-auto border-t px-4">
      {useful.map((step, index) => <li key={index} className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-2 py-2.5">
        <span className="tabular-nums text-muted-foreground">{(step.elapsedMs / 1000).toFixed(1)} 秒</span>
        <div><p className={step.outcome === "warning" ? "font-medium text-destructive" : "font-medium"}>{step.message}</p>
          {step.detail && <p className="mt-1 break-words text-muted-foreground">{step.detail}</p>}
        </div>
      </li>)}
    </ol> : <p className="border-t px-4 py-3 text-muted-foreground">{live
      ? "正在等待仓库文件或接口核对结果。"
      : "这次运行没有保存可展示的文件或接口核对明细。代码依据可在上方分析报告中查看。"}</p>}
  </details>
}

function WorkItemDetail({ detail, repository, canConfigure, onConfigure, reload, onError }: {
  detail: Detail
  repository: string
  canConfigure: boolean
  onConfigure: () => void
  reload: () => Promise<void>
  onError: (error: string) => void
}) {
  const [draft, setDraft] = useState("")
  const [pending, setPending] = useState<{ action: Job | "resolve"; text: string; error?: string }>()
  const [streamedReport, setStreamedReport] = useState<Report>()
  const [busy, setBusy] = useState(false)
  const [thread, setThread] = useState<string>()
  const [progress, setProgress] = useState("")
  const [execution, setExecution] = useState<ExecutionStep[]>([])
  const [imageUrl, setImageUrl] = useState<string>()
  const [confirmation, setConfirmation] = useState<"modify" | "resolve">()
  const [commitNotice, setCommitNotice] = useState("")
  const report = streamedReport ?? detail.report
  const latestModification = detail.modifications.find(entry => entry.threadId)
  const reportActivity = report?.questions?.at(-1)?.answeredAt || report?.completedAt || ""
  const modificationActivity = latestModification?.completedAt || latestModification?.startedAt || ""
  const currentThread = thread || (modificationActivity >= reportActivity
    ? latestModification?.threadId || report?.threadId
    : report?.threadId || latestModification?.threadId)
  const turns = [
    ...(report ? [...(report.analyses ?? []), report].map(entry => ({
      title: "Codex 分析", text: entry.question, answer: entry.markdown, date: entry.completedAt,
      timeline: entry.timeline, duration: entry.durationMs, model: entry.model,
    })) : []),
    ...(report?.questions ?? []).map(entry => ({
      title: "Codex", text: entry.question, answer: entry.answer, date: entry.answeredAt,
    })),
    ...detail.modifications.map(entry => ({
      title: entry.status === "success" || entry.status === "completed" ? "修改完成" :
        entry.status === "failed" ? "修改失败" : entry.status === "interrupted" ? "修改中断" : "正在修改",
      text: entry.requirements, answer: entry.markdown || entry.summary, date: entry.completedAt || entry.startedAt,
      files: entry.files, error: entry.error, timeline: entry.timeline, duration: entry.durationMs,
    })),
  ].sort((left, right) => (left.date || "").localeCompare(right.date || ""))

  const dueDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai", dateStyle: "short" }).format(new Date())
  const sendLabel = busy
    ? pending?.action === "analyze" ? "分析中" : pending?.action === "modify" ? "修改中" : pending?.action === "resolve" ? "提交中" : "等待回复"
    : confirmation === "modify" ? "确认修改" : confirmation === "resolve" ? "确认提交到 Foxhis" : "发送"

  async function submit(action: Job | "resolve") {
    const text = draft.trim()
    if (busy || (action !== "resolve" && !repository) || (action === "follow-up" && !text)) return
    setDraft("")
    setConfirmation(undefined)
    setPending({ action, text })
    setBusy(true)
    setProgress("")
    setExecution([])
    onError("")
    try {
      if (action === "resolve") {
        await api("resolve", { id: detail.id, notes: text, dueDate, confirmed: true })
        setCommitNotice("Foxhis 已确认提交。")
        await reload()
      } else {
        await runJob(action, {
          id: detail.id, repository, question: action === "modify" ? "" : text,
          requirements: action === "modify" ? text : "", confirmed: action === "modify",
          reportCompletedAt: report?.completedAt,
        }, event => {
          if (event.type === "thread") setThread(event.threadId)
          if (event.type === "result" && event.report) setStreamedReport(event.report)
          if (event.type === "progress" && event.message && !isInternalCommandStep({ message: event.message, outcome: event.outcome })) {
            setProgress(event.message)
            if (event.elapsedMs !== undefined) {
              const step = { message: event.message, elapsedMs: event.elapsedMs, detail: event.detail, outcome: event.outcome }
              setExecution(current => [...current.slice(-79), step])
            }
          }
        })
        if (action !== "follow-up") await reload()
      }
      setPending(undefined)
    } catch (error) {
      setPending({ action, text, error: errorText(error) })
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
          isPreviewable(attachment)
            ? <Button key={attachment.url} variant="outline" size="sm" onClick={() => setImageUrl(attachment.url)}>{attachment.name}</Button>
            : <Button key={attachment.url} asChild variant="outline" size="sm"><a href={attachment.url} target="_blank" rel="noreferrer">{attachment.name}</a></Button>
        )}</div>}
        {imageUrl && <ImagePreview id={detail.id} attachments={detail.attachments.filter(isPreviewable)} initialUrl={imageUrl} onClose={() => setImageUrl(undefined)} />}
        {detail.comments.length > 0 && <details className="rounded-md border p-3">
          <summary className="cursor-pointer text-sm font-medium">工单历史（{detail.comments.length}）</summary>
          {detail.comments.map((comment, index) => <div key={index} className="mt-3 border-l-2 border-border pl-3 text-sm"><p className="font-medium">{comment.author} <span className="font-normal text-muted-foreground">{comment.createdAt}</span></p><p className="whitespace-pre-wrap">{comment.content}</p></div>)}
        </details>}
      </CardContent>
    </Card>
    <Card>
      <CardHeader><CardTitle>Codex 排查</CardTitle></CardHeader>
      <CardContent>
        <section aria-label="工单对话" className="mx-auto max-w-[54rem] space-y-6">
          {turns.map((turn, index) => <article key={index} className="space-y-3">
            {turn.text && <p className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap break-words rounded-2xl bg-secondary px-4 py-2.5 text-sm">{turn.text}</p>}
            <div className="space-y-2 text-sm leading-relaxed">
              <div className="flex flex-wrap items-baseline gap-2">
                <h3 className="font-medium">{turn.title}</h3>
                {turn.date && <span className="text-xs text-muted-foreground">{time(turn.date)}</span>}
                {"model" in turn && turn.model && <span className="text-xs text-muted-foreground">{turn.model}</span>}
              </div>
              {turn.answer && <Markdown value={turn.answer} />}
              {"error" in turn && turn.error && <p className="text-destructive">{turn.error}</p>}
              {"files" in turn && turn.files?.map(file => <p key={file} className="break-all font-mono text-xs">{file}</p>)}
              {"timeline" in turn && !!turn.timeline?.length && <ExecutionRecord steps={turn.timeline} duration={turn.duration} />}
            </div>
          </article>)}
          {pending && <article className="space-y-2">
            <p className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap break-words rounded-2xl bg-secondary px-4 py-2.5 text-sm">
              {pending.text || (pending.action === "analyze" ? "分析最新工单" : pending.action === "modify" ? "按报告修改" : "提交处理结果")}
            </p>
            {pending.error ? <div className="flex flex-wrap items-center gap-2">
              <p role="alert" className="text-sm text-destructive">{pending.error}</p>
              <Button variant="outline" size="sm" disabled={Boolean(draft.trim())} onClick={() => {
                setDraft(pending.text)
                if (pending.action === "modify" || pending.action === "resolve") setConfirmation(pending.action)
                setPending(undefined)
              }}>重新编辑</Button>
            </div> : <p role="status" className="text-sm text-muted-foreground">
              {progress || (pending.action === "resolve" ? "正在提交处理结果…" : "Codex 正在处理…")}
            </p>}
            {execution.some(hasVisibleExecutionDetail) && <ExecutionRecord steps={execution} />}
          </article>}
          {commitNotice && <p role="status" className="text-sm text-emerald-700">{commitNotice}</p>}
          <form className="overflow-hidden rounded-2xl border bg-card shadow-sm focus-within:border-primary/50"
            onSubmit={event => { event.preventDefault(); void submit(confirmation ?? (report ? "follow-up" : "analyze")) }}>
            {!repository && <div className="px-3 pt-2 text-sm text-muted-foreground">
              {canConfigure ? <Button type="button" variant="ghost" size="sm" onClick={onConfigure}>配置项目仓库</Button>
                : "此工单缺少项目资料"}
            </div>}
            {confirmation && <div className="mx-3 mt-3 flex flex-wrap items-start gap-2 rounded-xl border border-primary/15 bg-primary/5 p-3 text-sm">
              {confirmation === "modify" ? <FilePenLine className="mt-0.5 size-4 text-primary" aria-hidden /> : <ClipboardCheck className="mt-0.5 size-4 text-primary" aria-hidden />}
              <div className="min-w-0 flex-1">
                <p className="font-medium">{confirmation === "modify" ? "按报告修改" : "填写处理结果"}</p>
                <p className="mt-1 break-words text-xs leading-relaxed text-muted-foreground">
                  {confirmation === "modify" ? "目标仓库 " + repository : "将向 Foxhis 提交计划完成日期 " + dueDate + "、预估工时 1 小时、完成度 100% 和备注。"}
                </p>
              </div>
              <Button type="button" variant="ghost" size="xs" onClick={() => setConfirmation(undefined)}>取消</Button>
            </div>}
            <Textarea aria-label="输入消息" value={draft} rows={2} maxLength={confirmation === "resolve" ? 3000 : 4000}
              className="min-h-16 resize-y rounded-none border-0 bg-transparent px-4 py-3 shadow-none focus-visible:ring-0"
              placeholder={confirmation === "resolve" ? "填写 Foxhis 备注（选填）…" : confirmation === "modify" ? "输入修改要求（选填）…" : "输入消息…"}
              onChange={event => setDraft(event.target.value)} />
            <div className="flex flex-wrap items-center gap-2 border-t bg-muted/40 px-3 py-2">
              <div className="flex flex-wrap gap-1" role="group" aria-label="工单操作">
                <Button type="button" variant="ghost" size="sm" className="rounded-lg" disabled={busy || !repository} onClick={() => void submit("analyze")}>
                  <Search aria-hidden />{report ? "重新分析" : "分析工单"}
                </Button>
                <Button type="button" variant={confirmation === "modify" ? "secondary" : "ghost"} size="sm" className="rounded-lg"
                  aria-pressed={confirmation === "modify"} disabled={busy || !repository || !report}
                  onClick={() => setConfirmation(confirmation === "modify" ? undefined : "modify")}><FilePenLine aria-hidden />按报告修改</Button>
                <Button type="button" variant={confirmation === "resolve" ? "secondary" : "ghost"} size="sm" className="rounded-lg"
                  aria-pressed={confirmation === "resolve"} disabled={busy}
                  onClick={() => setConfirmation(confirmation === "resolve" ? undefined : "resolve")}><ClipboardCheck aria-hidden />填写处理结果</Button>
              </div>
              <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                <SessionLink thread={currentThread} />
                <Button size="sm" className="rounded-lg" disabled={busy || (confirmation !== "resolve" && !repository) || (!confirmation && !draft.trim())}>
                  {busy ? <LoaderCircle className="motion-safe:animate-spin" aria-hidden /> : <ArrowUp aria-hidden />}{sendLabel}
                </Button>
              </div>
            </div>
          </form>
        </section>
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
  const [lookupOpen, setLookupOpen] = useState(false)
  const [, refreshSettings] = useState(0)

  useEffect(() => {
    let current = true
    void api<Session>("session").then(session => {
      if (!current) return
      if (session.role === "qa") {
        window.location.replace("/qa")
      } else {
        setQueue(queue => queue ?? { site: session.site, role: session.role, items: [] })
        void api<Queue>("items").then(result => {
          if (current) setQueue(result)
        }).catch(error => {
          if (current) setError(errorText(error))
        })
      }
    }).catch(() => {})
    return () => { current = false }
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
      {queue && <div className="work-actions flex flex-wrap items-center gap-2"><span className="work-online">Foxhis 已连接</span>
        {queue.role === "admin" && <Button asChild variant="outline" size="sm"><a href="/?view=users"><UsersRound aria-hidden />用户管理</a></Button>}
        {queue.role === "admin" && <Button asChild variant="outline" size="sm"><a href="/?view=projects"><FolderGit2 aria-hidden />测试项目</a></Button>}
        <Button variant="outline" size="sm" onClick={() => setLookupOpen(true)}><Search aria-hidden />XOP 接口查询</Button>
        <Button variant="outline" size="sm" onClick={() => setSettingsOpen(true)}><Settings2 aria-hidden />项目配置</Button>
        <Button variant="outline" size="sm" onClick={() => { void api<Queue>("items").then(setQueue).catch(error => setError(errorText(error))) }}><RefreshCw aria-hidden />刷新工单</Button>
        <Button variant="ghost" size="sm" onClick={() => { void api("logout").then(() => {
          setSettingsOpen(false)
          setLookupOpen(false)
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
      {!queue ? <Login onLogin={result => {
        localStorage.setItem("workmate.site", result.site)
        if (result.role === "qa") window.location.replace("/qa")
        else {
          setQueue({ site: result.site, role: result.role, items: [] })
          void api<Queue>("items").then(setQueue).catch(error => setError(errorText(error)))
        }
      }} /> : <>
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
    {queue && lookupOpen && <InterfaceLookup onClose={() => setLookupOpen(false)} />}
  </>
}

