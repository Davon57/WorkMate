export type WorkItem = {
  id: string
  title: string
  status: string
  projects: string[]
  projectId?: string
  progress: string
  creator?: string
  updatedAt?: string
}

export type ExecutionStep = { message: string; elapsedMs: number; detail?: string; outcome?: "ok" | "warning" | "no_match" }

export type AnalysisRecord = {
  markdown: string
  repository: string
  completedAt: string
  model?: string
  timeline?: ExecutionStep[]
  durationMs?: number
  threadId?: string
  question?: string
}

export type Report = AnalysisRecord & {
  analyses?: AnalysisRecord[]
  questions?: { question: string; answer: string; answeredAt: string }[]
}

export type Modification = {
  status: string
  requirements?: string
  markdown?: string
  summary?: string
  error?: string
  files?: string[]
  completedAt?: string
  startedAt?: string
  threadId?: string
  timeline?: ExecutionStep[]
  durationMs?: number
}

export type Detail = WorkItem & {
  site: string
  description: string
  createdAt?: string
  comments: { author: string; content: string; createdAt?: string }[]
  attachments: { name: string; url: string }[]
  report?: Report | null
  modifications: Modification[]
}

export type Role = "admin" | "developer" | "qa"
export type Session = { site: string; username: string; role: Role }
export type Queue = Pick<Session, "site" | "role"> & { items: WorkItem[] }
export type Job = "analyze" | "follow-up" | "modify"

async function request(endpoint: string, body: object): Promise<Response> {
  const response = await fetch(`/api/${endpoint}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    const result = await response.json().catch(() => null)
    const detail = result?.detail
    throw new Error(typeof detail === "string" ? detail : `操作失败，请检查输入或服务状态（${response.status}）。`)
  }
  return response
}

export async function api<T>(endpoint: string, payload = {}): Promise<T> {
  return (await request(endpoint, payload)).json()
}

export async function runJob(
  action: Job,
  payload: object,
  onEvent: (event: { type: string; threadId?: string; report?: Report } & Partial<ExecutionStep>) => void,
) {
  const response = await request(action, payload)
  if (!response.body) throw new Error("服务未返回执行进度。")
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let pending = ""
  let complete = false
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      pending += value
      const lines = pending.split("\n")
      pending = lines.pop() ?? ""
      for (const line of lines) {
        if (!line.trim()) continue
        const event = JSON.parse(line)
        if (event.type === "error") throw new Error(event.message || "执行失败。")
        if (event.type === "result") complete = true
        onEvent(event)
      }
    }
    if (!complete) throw new Error("执行连接已中断，请重新打开工单查看已保存的结果。")
  } finally {
    await reader.cancel()
  }
}

