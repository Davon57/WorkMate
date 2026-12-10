import { ArrowUp, ClipboardCheck, FolderGit2, ImagePlus, LoaderCircle, LogOut, MessageSquare, PanelLeft, Plus, X } from "lucide-react"
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import { Button } from "./components/ui/button"
import { Label } from "./components/ui/label"
import { Textarea } from "./components/ui/textarea"
import { WorkSelect } from "./components/ui/work-select"
import { api, type Session } from "./api"

type Attachment = { name: string; data: string }
type ConversationSummary = { id: string; project: string; title: string; updated_at: string }
type Conversation = Pick<ConversationSummary, "id" | "project" | "title"> & {
  turns: { id: string; question: string; answer: string; created_at: string; images: string[] }[]
}
const maxImages = 3
const imageTypes = ["image/png", "image/jpeg", "image/webp"]
const errorText = (error: unknown) => error instanceof Error ? error.message : "操作失败，请重试。"

function rememberConversation(id?: string) {
  const url = new URL(window.location.href)
  if (id) url.searchParams.set("conversation", id)
  else url.searchParams.delete("conversation")
  window.history.replaceState(null, "", url)
}

function readImage(file: File): Promise<Attachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve({ name: file.name || "截图", data: String(reader.result) })
    reader.onerror = () => reject(new Error("无法读取截图，请重新添加。"))
    reader.readAsDataURL(file)
  })
}

export function QaApp() {
  const [session, setSession] = useState<Session>()
  const [projects, setProjects] = useState<string[]>()
  const [project, setProject] = useState("")
  const [text, setText] = useState("")
  const [images, setImages] = useState<Attachment[]>([])
  const [error, setError] = useState("")
  const [conversation, setConversation] = useState<Conversation>()
  const [conversations, setConversations] = useState<ConversationSummary[]>()
  const [listError, setListError] = useState("")
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [opening, setOpening] = useState(false)
  const [busy, setBusy] = useState(false)
  const [reading, setReading] = useState(false)
  const imageInput = useRef<HTMLInputElement>(null)
  const transcript = useRef<HTMLElement>(null)
  const lastRequest = useRef<{ id: string; project: string; conversation?: string; text: string; images: Attachment[] }>(null)

  useEffect(() => {
    document.title = "功能验证 · WorkMate"
    let current = true
    void api<Session>("session").then(account => {
      if (!current) return
      if (account.role !== "qa" && account.role !== "admin") {
        window.location.replace("/")
        return
      }
      setSession(account)
      void api<ConversationSummary[]>("qa/conversations").then(result => {
        if (current) setConversations(existing => existing ?? result)
      }).catch(error => { if (current) setListError(errorText(error)) })
      void api<{ projects: string[] }>("qa/projects").then(({ projects }) => {
        if (!current) return
        setProjects(projects)
        if (projects.length === 1) setProject(projects[0])
      }).catch(error => { if (current) setError(errorText(error)) })
      const id = new URLSearchParams(window.location.search).get("conversation")
      if (id) {
        setOpening(true)
        void api<Conversation>("qa/conversation", { id }).then(result => {
          if (current) setConversation(result)
        }).catch(error => {
          if (current) setError(errorText(error))
        }).finally(() => {
          if (current) setOpening(false)
        })
      }
    }).catch(() => { if (current) window.location.replace("/") })
    return () => { current = false }
  }, [])

  useLayoutEffect(() => {
    const view = transcript.current
    if (view) view.scrollTop = view.scrollHeight
  }, [conversation, busy])

  async function addImages(files: File[]) {
    if (!files.length || busy || reading || opening) return
    setError("")
    if (images.length + files.length > maxImages) {
      setError("最多添加 3 张截图。")
      return
    }
    if (files.some(file => !imageTypes.includes(file.type) || file.size > 2 * 1024 * 1024)) {
      setError("请添加 2 MB 以内的 PNG、JPEG 或 WebP 图片。")
      return
    }
    setReading(true)
    try {
      const attachments = await Promise.all(files.map(readImage))
      setImages(current => [...current, ...attachments])
    } catch (error) {
      setError(errorText(error))
    } finally {
      setReading(false)
    }
  }

  async function analyze(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const selectedProject = conversation?.project ?? project
    if (!projects?.includes(selectedProject) || (!text.trim() && !images.length) || busy || reading || opening) return
    setBusy(true)
    setError("")
    try {
      const question = text.trim()
      const id = conversation?.id
      const previous = lastRequest.current
      const requestId = previous && previous.project === selectedProject && previous.conversation === id &&
        previous.text === question && previous.images === images ? previous.id :
        Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("")
      lastRequest.current = { id: requestId, project: selectedProject, conversation: id, text: question, images }
      const result = await api<Conversation>("qa/ask", {
        requestId, conversationId: id, project: selectedProject, text: question,
        images: images.map(image => image.data.split(",", 2)[1]),
      })
      setConversation(result)
      rememberConversation(result.id)
      setText("")
      setImages([])
      lastRequest.current = null
      const latest = result.turns.at(-1)
      if (latest) {
        const summary = { id: result.id, project: result.project, title: result.title, updated_at: latest.created_at }
        setConversations(current => [summary, ...(current ?? []).filter(item => item.id !== result.id)])
        setListError("")
      }
    } catch (error) {
      setError(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  function newConversation() {
    if (conversation) setProject(conversation.project)
    setConversation(undefined)
    rememberConversation()
    setText("")
    setImages([])
    setError("")
    setSidebarOpen(false)
    lastRequest.current = null
  }

  async function openConversation(id: string) {
    setOpening(true)
    setError("")
    try {
      const result = await api<Conversation>("qa/conversation", { id })
      setConversation(result)
      rememberConversation(result.id)
      setText("")
      setImages([])
      setSidebarOpen(false)
      lastRequest.current = null
    } catch (error) {
      setError(errorText(error))
    } finally {
      setOpening(false)
    }
  }

  if (!session) return <p role="status" className="p-6">正在检查登录状态…</p>

  const selectedProject = conversation?.project ?? project
  const locked = busy || opening
  const inConversation = !!conversation || busy

  return (
    <div className={`flex flex-col bg-[#f8f8fc] ${inConversation ? "h-[100dvh] overflow-hidden" : "min-h-[100dvh]"}`}>
      <header className="shrink-0 border-b border-[#e7e6f0] bg-white">
        <div className="flex min-h-16 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 sm:px-6">
          <Button type="button" variant="ghost" size="icon-sm" aria-label="会话" aria-expanded={sidebarOpen}
            aria-controls="qa-conversations" className="lg:hidden" onClick={() => setSidebarOpen(open => !open)}>
            <PanelLeft aria-hidden />
          </Button>
          <span className="grid size-8 shrink-0 place-items-center rounded-[10px] bg-[#5140d6] text-white">
            <ClipboardCheck size={18} aria-hidden />
          </span>
          <span className="text-sm font-semibold tracking-tight sm:text-[15px]">WorkMate <span className="ml-1 font-medium text-[#616580]">测试工作台</span></span>
          <div className="order-last flex w-full items-center gap-2 sm:order-none sm:ml-3 sm:w-auto sm:border-l sm:border-[#e7e6f0] sm:pl-4">
            <FolderGit2 size={16} className="shrink-0 text-[#696987]" aria-hidden />
            <Label htmlFor="qa-project" className="sr-only">项目</Label>
            <div className="w-44 min-w-0">
              <WorkSelect id="qa-project" label="项目" value={selectedProject} disabled={locked || !!conversation || !projects?.length}
                options={(conversation ? [conversation.project] : projects ?? []).map(name => ({ value: name, label: name }))}
                placeholder={!projects ? "正在读取项目…" : projects.length ? "选择项目" : "暂无可用项目"}
                onChange={setProject} />
            </div>
          </div>
          <span className="ml-auto hidden max-w-48 truncate text-xs text-[#616580] sm:block" title={session.username}>{session.username}</span>
          <Button variant="ghost" size="sm" className="ml-auto text-[#545872] sm:ml-0" onClick={() => {
            void api("logout").then(() => window.location.replace("/"))
              .catch(error => setError(errorText(error)))
          }}><LogOut aria-hidden />退出<span className="hidden sm:contents">登录</span></Button>
        </div>
      </header>
      <div className={`grid min-h-0 flex-1 lg:grid-cols-[16rem_minmax(0,1fr)] xl:grid-cols-[17rem_minmax(0,1fr)] ${inConversation
        ? sidebarOpen ? "grid-rows-[auto_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]" : "grid-rows-[minmax(0,1fr)]"
        : ""}`}>
        <aside id="qa-conversations" aria-label="会话" className={`${sidebarOpen ? "block" : "hidden"} min-w-0 border-b border-[#e7e6f0] bg-[#f1f1f8] lg:block lg:border-r lg:border-b-0`}>
          <div className="flex flex-col gap-4 p-4 lg:sticky lg:top-0 lg:max-h-full lg:p-5">
            <Button type="button" variant="outline" className="h-10 w-full justify-start rounded-xl border-[#dcd9f0] bg-white text-[#4433a0] hover:bg-[#eeeafe] hover:text-[#362582]" disabled={locked || reading}
              onClick={newConversation}><Plus aria-hidden />新建会话</Button>
            <nav aria-label="我的会话" className="max-h-[min(18rem,25dvh)] min-h-0 space-y-1 overflow-y-auto lg:max-h-none">
              <p className="px-2 pb-1 text-xs font-semibold text-[#696987]">会话</p>
              {listError && <p role="alert" className="px-2 py-2 text-sm text-destructive">{listError}</p>}
              {!conversations && !listError && <p role="status" className="px-2 py-2 text-sm text-muted-foreground">正在读取会话…</p>}
              {conversations?.length === 0 && <p className="px-2 py-2 text-sm text-muted-foreground">暂无会话</p>}
              {conversations?.map(item => (
                <button key={item.id} type="button" title={item.title} disabled={locked || reading}
                  aria-current={conversation?.id === item.id ? "true" : undefined}
                  onClick={() => {
                    if (conversation?.id === item.id) setSidebarOpen(false)
                    else void openConversation(item.id)
                  }}
                  className="flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2.5 text-left text-sm text-[#383b55] hover:bg-white aria-[current=true]:bg-[#e7e2fd] aria-[current=true]:text-[#3c289b]">
                  <MessageSquare size={15} className="mt-0.5 shrink-0 opacity-70" aria-hidden />
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{item.title}</span>
                    <span className="mt-1 block truncate text-xs text-[#626580]">{item.project} · {new Date(item.updated_at).toLocaleDateString("zh-CN")}</span>
                  </span>
                </button>
              ))}
            </nav>
          </div>
        </aside>
      <main className={`mx-auto flex w-full min-h-0 min-w-0 max-w-[54rem] flex-col px-4 sm:px-8 ${inConversation
        ? "pt-3 pb-3 sm:pt-5 sm:pb-4"
        : "pt-12 pb-10 sm:pt-[clamp(4.5rem,13vh,9rem)]"}`}>
        <div className={inConversation ? "shrink-0 border-b border-[#e7e6f0] pb-3" : "text-center"}>
          {!inConversation && <span className="mx-auto mb-5 grid size-12 place-items-center rounded-2xl border border-[#dfd7ff] bg-[#eee9ff] text-[#5140d6]">
            <ClipboardCheck size={23} aria-hidden />
          </span>}
          <h1 className={`font-semibold tracking-tight text-[#24213d] ${inConversation ? "truncate text-xl sm:text-2xl" : "break-words text-3xl sm:text-4xl"}`}
            title={conversation?.title}>{conversation?.title ?? (busy ? "新会话" : "这个表现正常吗？")}</h1>
          {!inConversation && <p className="mt-3 text-sm text-[#616580] sm:text-base">用文字或截图描述你看到的现象。</p>}
        </div>
        {inConversation && (
          <section ref={transcript} aria-label="咨询对话" tabIndex={0}
            className="min-h-0 flex-1 space-y-8 overflow-x-hidden overflow-y-auto overscroll-contain py-5 pr-1 [scrollbar-gutter:stable] focus-visible:outline-primary">
            {conversation?.turns.map(turn => (
              <article key={turn.id} className="space-y-4">
                <div className="ml-auto w-fit max-w-[90%] rounded-2xl rounded-tr-md bg-[#eae5ff] px-4 py-3 text-[#302750] sm:max-w-[75%]">
                  {turn.question && <p className="break-words whitespace-pre-wrap">{turn.question}</p>}
                  {turn.images.length > 0 && <div className="mt-2 flex flex-wrap gap-2">
                    {turn.images.map((id, index) => (
                      <a key={id} href={`/api/qa/screenshot/${id}`} target="_blank" rel="noreferrer">
                        <img src={`/api/qa/screenshot/${id}`} alt={`查看截图 ${index + 1}`}
                          loading="lazy" className="h-20 w-28 rounded-lg border bg-card object-contain" />
                      </a>
                    ))}
                  </div>}
                  <time dateTime={turn.created_at} className="mt-2 block text-xs text-muted-foreground">
                    {new Date(turn.created_at).toLocaleString("zh-CN")}
                  </time>
                </div>
                <div className="flex items-start gap-3">
                  <span className="grid size-8 shrink-0 place-items-center rounded-[10px] bg-[#eee9ff] text-[#5140d6]">
                    <ClipboardCheck size={17} aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1 pt-1">
                    <h2 className="text-sm font-semibold text-[#302750]">WorkMate</h2>
                    <div className="markdown break-words text-[15px] leading-relaxed">
                    <ReactMarkdown remarkPlugins={[remarkGfm]} disallowedElements={["img", "a"]} unwrapDisallowed>
                      {turn.answer}
                    </ReactMarkdown>
                    </div>
                  </div>
                </div>
              </article>
            ))}
            {busy && <article className="space-y-4">
              <div className="ml-auto w-fit max-w-[90%] rounded-2xl rounded-tr-md bg-[#eae5ff] px-4 py-3 text-[#302750] sm:max-w-[75%]">
                {text.trim() && <p className="break-words whitespace-pre-wrap">{text.trim()}</p>}
                {images.length > 0 && <span className="text-sm text-muted-foreground">{images.length} 张截图</span>}
              </div>
              <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                <LoaderCircle size={16} className="animate-spin text-primary" aria-hidden />WorkMate 正在核对项目资料…
              </p>
            </article>}
          </section>
        )}
        {projects?.length === 0 && <p className="mt-3 text-sm text-muted-foreground">请联系管理员配置测试项目。</p>}
        {conversation && projects && !projects.includes(conversation.project) &&
          <p className="mt-3 text-sm text-muted-foreground">原项目当前不可用，可以查看对话或新建会话。</p>}
        <form onSubmit={analyze} className={`shrink-0 overflow-hidden rounded-[22px] border border-[#dcd9ed] bg-white shadow-[0_10px_30px_-18px_#42348266] transition-colors focus-within:border-[#a498ed] ${inConversation ? "mt-2" : "mt-6 sm:mt-8"}`}>
          <div className="px-4 pt-3 sm:px-5">
            <Label className="sr-only" htmlFor="qa-question">描述问题</Label>
            <Textarea id="qa-question" value={text} onChange={event => setText(event.target.value)} disabled={locked}
              maxLength={4000} placeholder={conversation ? "继续追问，或粘贴新的截图。" : "直接说你遇到了什么，也可以粘贴截图。"}
              className={`resize-y border-0 px-0 py-2 text-base shadow-none focus-visible:ring-0 ${inConversation
                ? "h-16 min-h-12 max-h-[25dvh]" : "min-h-28 sm:min-h-36"}`}
              onPaste={event => {
                const files = Array.from(event.clipboardData.files)
                if (!files.length) return
                if (!event.clipboardData.getData("text/plain")) event.preventDefault()
                void addImages(files)
              }} />
            {images.length > 0 && (
              <ul aria-label="已添加截图" className="flex flex-wrap gap-3 pb-4">
                {images.map((image, index) => <li key={index} className="relative">
                  <img src={image.data} alt={image.name} className="h-20 w-28 rounded-lg border bg-background object-contain" />
                  <Button type="button" size="icon-xs" variant="outline" disabled={locked}
                    aria-label={`移除截图 ${index + 1}`} className="absolute -top-1.5 -right-1.5 rounded-full"
                    onClick={() => setImages(current => current.filter((_, position) => position !== index))}><X aria-hidden /></Button>
                </li>)}
              </ul>
            )}
            {error && <p role="alert" className="pb-4 text-sm text-destructive">{error}</p>}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#efedf6] px-4 py-2.5 sm:px-5">
            <div className="flex flex-wrap items-center gap-3">
              <input ref={imageInput} type="file" accept={imageTypes.join(",")} multiple hidden
                onChange={event => {
                  void addImages(Array.from(event.target.files ?? []))
                  event.target.value = ""
                }} />
              <Button type="button" variant="ghost" size="sm" className="rounded-lg text-[#545872]" disabled={locked || reading || images.length >= maxImages}
                onClick={() => imageInput.current?.click()}><ImagePlus aria-hidden />添加截图</Button>
              <span className="hidden text-xs text-muted-foreground sm:inline">可粘贴 · 最多 3 张，每张 2 MB</span>
            </div>
            <Button type="submit" className="rounded-full px-4" disabled={!projects?.includes(selectedProject) || (!text.trim() && !images.length) || locked || reading}>
              {busy ? <LoaderCircle className="animate-spin" aria-hidden /> : <ArrowUp aria-hidden />}
              {busy ? "正在分析" : conversation ? "发送追问" : "开始分析"}
            </Button>
          </div>
        </form>
      </main>
      </div>
    </div>
  )
}
