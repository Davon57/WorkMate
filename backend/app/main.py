import asyncio
import base64
import json
import os
import secrets
import sys
import tempfile
import uuid
from time import monotonic
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path

import httpx
from fastapi import Cookie, Depends, FastAPI, Header, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, SecretStr, StringConstraints
from typing import Annotated, Literal
from zoneinfo import ZoneInfo

from . import catalog
from .foxhis import DEFAULT_SITE, Foxhis, FoxhisError
from .runner import PROMPT, repository_root, run_codex, snapshot
from .mysql_reports import MySQLReports
from .storage import remember, remembered_password


Identifier = Annotated[str, StringConstraints(pattern=r"^[0-9]{1,20}$")]
ShortText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2048)]
ROOT = Path(__file__).resolve().parents[2]
COOKIE = "workmate_session"


def now():
    return datetime.now(timezone.utc).isoformat()


class Login(BaseModel):
    site: ShortText = DEFAULT_SITE
    username: ShortText
    password: SecretStr = SecretStr("")
    remember: bool = False


class Ticket(BaseModel):
    id: Identifier


class Repository(BaseModel):
    repository: ShortText


class Image(Ticket):
    attachmentUrl: ShortText


class Resolve(Ticket):
    notes: str = Field(default="", max_length=3000)
    dueDate: str
    confirmed: Literal[True]


class Job(Ticket):
    repository: ShortText | None = None
    reportCompletedAt: str | None = None
    question: str = Field(default="", max_length=4000)
    requirements: str = Field(default="", max_length=4000)
    confirmed: bool = False


class Lookup(BaseModel):
    id: str = Field(default="", max_length=120)
    method: str = Field(default="", max_length=250)
    version: str = Field(default="", max_length=100)


def create_app(foxhis_factory=Foxhis, codex_runner=run_codex, *, report_store=None):
    sessions = {}
    keys = {}
    active_jobs = set()
    active_writes = set()
    reports = report_store

    @asynccontextmanager
    async def lifespan(_):
        nonlocal reports
        if report_store is None:
            database_url = os.environ.get("WORKMATE_DATABASE_URL")
            if not database_url:
                raise RuntimeError("请配置 WORKMATE_DATABASE_URL，WorkMate 需要连接 MySQL。")
            reports = MySQLReports(database_url)
        try:
            if report_store is None:
                await asyncio.to_thread(reports.initialize)
            yield
        finally:
            for task in tuple(app.state.jobs):
                task.cancel()
            await asyncio.gather(*app.state.jobs, return_exceptions=True)
            await asyncio.gather(*(session.client.aclose() for session in sessions.values()))
            if report_store is None:
                await asyncio.to_thread(reports.close)

    app = FastAPI(title="WorkMate", lifespan=lifespan)

    @app.middleware("http")
    async def local_requests(request: Request, call_next):
        if request.url.hostname not in ("127.0.0.1", "localhost", "::1", "testserver"):
            return JSONResponse({"detail": "WorkMate 当前仅供本机访问。"}, 403)
        if request.method == "POST" and request.url.path.startswith("/api/"):
            origin = request.headers.get("origin")
            allowed = {f"http://{hostname}:{port}" for hostname in ("localhost", "127.0.0.1")
                       for port in ("5173", os.environ.get("WORKMATE_PORT", "62115"))}
            if (origin and origin not in allowed) or request.headers.get("sec-fetch-site") == "cross-site":
                return JSONResponse({"detail": "来源不受信任。"}, 403)
        return await call_next(request)

    @app.exception_handler(FoxhisError)
    async def foxhis_error(_, error):
        return JSONResponse({"detail": str(error)}, 400)

    @app.exception_handler(httpx.HTTPError)
    async def upstream_error(_, __):
        return JSONResponse({"detail": "无法读取 Foxhis。请检查网络、登录状态或工单访问权限。"}, 502)

    def signed_in(workmate_session: str | None = Cookie(default=None)):
        session = sessions.get(workmate_session)
        if not session:
            raise HTTPException(401, "请先连接 Foxhis。")
        return session

    def queue_status(session, identifier, report, history):
        if history:
            latest = history[0]
            if latest.get("status") == "running":
                return "修改中" if (session.site, session.username, identifier) in active_jobs else "修改中断"
            if latest.get("status") == "failed":
                return "修改失败"
            if latest.get("status") == "interrupted":
                return "修改中断"
            if latest.get("files"):
                return "已有修改"
        return "已有分析" if report else "待分析"

    @app.get("/api/health")
    def health():
        return {"status": "ok"}

    @app.post("/api/login")
    async def login(body: Login, request: Request, response: Response):
        warning = ""
        password = body.password.get_secret_value()
        if not password:
            try:
                password = await asyncio.to_thread(remembered_password, body.site, body.username) or ""
            except Exception:
                password = ""
        if not password:
            raise HTTPException(400, "请输入 Foxhis 密码。")
        candidate = foxhis_factory(body.site, body.username, password)
        try:
            await candidate.login()
            items = await candidate.assigned()
        except BaseException:
            await candidate.client.aclose()
            raise
        if body.remember:
            try:
                await asyncio.to_thread(remember, candidate)
            except Exception:
                warning = "已连接。系统凭据库不可用，本次没有保存密码。"
        if old_session := sessions.get(request.cookies.get(COOKIE)):
            if any(key[:2] == (old_session.site, old_session.username) for key in active_jobs if isinstance(key, tuple)):
                await candidate.client.aclose()
                raise HTTPException(409, "有 Codex 任务正在执行，请等待任务结束。")
            sessions.pop(request.cookies.get(COOKIE), None)
            await old_session.client.aclose()
        token = secrets.token_urlsafe(32)
        sessions[token] = candidate
        response.set_cookie(COOKIE, token, httponly=True, samesite="strict")
        return {"site": candidate.site, "items": await asyncio.to_thread(decorate, candidate, items), "warning": warning}

    def decorate(session, items):
        output = []
        for item in items:
            try:
                identifier = item["id"]
                progress = queue_status(session, identifier, reports.read(session, identifier),
                                        reports.read(session, identifier, history=True))
            except (OSError, ValueError):
                progress = "记录读取失败"
            output.append({**item, "progress": progress})
        return output

    @app.post("/api/logout")
    async def logout(request: Request, response: Response, session=Depends(signed_in)):
        if any(key[:2] == (session.site, session.username) for key in active_jobs if isinstance(key, tuple)):
            raise HTTPException(409, "有 Codex 任务正在执行，请等待任务结束。")
        sessions.pop(request.cookies.get(COOKIE), None)
        await session.client.aclose()
        response.delete_cookie(COOKIE)
        return {"ok": True}

    @app.post("/api/items")
    async def items(session=Depends(signed_in)):
        return {"site": session.site, "items": await asyncio.to_thread(decorate, session, await session.assigned())}

    @app.post("/api/statuses")
    async def statuses(session=Depends(signed_in)):
        return {"statuses": await session.statuses()}

    @app.post("/api/detail")
    async def detail(body: Ticket, session=Depends(signed_in)):
        issue = await session.detail(body.id)
        report = await asyncio.to_thread(reports.read, session, body.id)
        history = await asyncio.to_thread(reports.read, session, body.id, history=True)
        if (session.site, session.username, body.id) not in active_jobs:
            history = [{**item, "status": "interrupted"} if item.get("status") == "running" else item for item in history]
        return {**issue, "site": session.site, "report": report, "modifications": history,
                "progress": queue_status(session, body.id, report, history)}

    @app.post("/api/repository")
    async def repository(body: Repository, _=Depends(signed_in)):
        try:
            return {"path": str(await repository_root(body.repository))}
        except (OSError, RuntimeError) as error:
            raise HTTPException(400, str(error)) from error

    @app.post("/api/image")
    async def image(body: Image, session=Depends(signed_in)):
        payload, mime = await session.image(await session.detail(body.id), body.attachmentUrl)
        return {"image": f"data:{mime};base64,{base64.b64encode(payload).decode('ascii')}"}

    @app.post("/api/interface")
    async def lookup(body: Lookup, session=Depends(signed_in)):
        if not (body.id.strip() or body.method.strip()):
            raise HTTPException(422, "请输入接口编号或方法名。")
        return await catalog.find(session, body.id.strip(), body.method.strip(), body.version.strip())

    @app.post("/api/internal/interface", include_in_schema=False)
    async def internal_lookup(body: Lookup, authorization: str = Header(default="")):
        session = keys.get(authorization.removeprefix("Bearer "))
        if not session:
            raise HTTPException(401, "接口查询授权已失效。")
        return await lookup(body, session)

    @app.post("/api/resolve")
    async def resolve_issue(body: Resolve, session=Depends(signed_in)):
        current_date = datetime.now(ZoneInfo("Asia/Shanghai")).date().isoformat()
        if body.dueDate != current_date:
            raise HTTPException(409, "日期已变化，请刷新后重新确认。")
        key = session.site, body.id
        if key in active_writes:
            raise HTTPException(409, "此工单正在提交。")
        active_writes.add(key)
        try:
            await session.resolve(body.id, body.dueDate, body.notes.strip())
            return {"saved": True}
        finally:
            active_writes.discard(key)

    @app.post("/api/{action}")
    async def execute(action: Literal["analyze", "follow-up", "modify"], body: Job, session=Depends(signed_in)):
        previous = await asyncio.to_thread(reports.read, session, body.id)
        modify = action == "modify"
        follow = action == "follow-up"
        if modify or follow:
            if not previous or previous.get("completedAt") != body.reportCompletedAt:
                raise HTTPException(409, "报告已变化，请重新打开工单。")
        if modify and not body.confirmed:
            raise HTTPException(409, "请确认要修改目标仓库。")
        if follow and not body.question.strip():
            raise HTTPException(422, "请输入追问。")
        target = previous.get("repository") if follow else body.repository or (previous or {}).get("repository")
        if not target:
            raise HTTPException(422, "请选择目标 Git 仓库。")
        try:
            directory = await repository_root(target)
        except (OSError, RuntimeError) as error:
            raise HTTPException(400, str(error)) from error
        issue = await session.detail(body.id)
        job_key = (session.site, session.username, body.id)
        if job_key in active_jobs or directory in active_jobs:
            raise HTTPException(409, "此工单或仓库已有任务在运行。")
        active_jobs.update((job_key, directory))
        try:
            latest = await asyncio.to_thread(reports.read, session, body.id)
            if (modify or follow) and (not latest or latest.get("completedAt") != body.reportCompletedAt):
                raise HTTPException(409, "报告已变化，请重新打开工单。")
        except (Exception, asyncio.CancelledError):
            active_jobs.difference_update((job_key, directory))
            raise
        previous = latest
        queue = asyncio.Queue()

        async def emit(kind, **details):
            await queue.put(json.dumps({"type": kind, **details}, ensure_ascii=False) + "\n")

        async def perform():
            token = secrets.token_urlsafe(32)
            keys[token] = session
            history = []
            entry = None
            initial_files = {}
            timeline = []
            started = monotonic()

            async def changed_files():
                final_files = await snapshot(directory)
                return sorted(name for name in initial_files.keys() | final_files.keys()
                              if initial_files.get(name) != final_files.get(name))
            try:
                history = await asyncio.to_thread(reports.read, session, body.id, history=True)
                completed_thread = next((item.get("threadId") for item in history
                                         if item.get("repository") == str(directory) and item.get("threadId")), None)
                original_thread = (previous or {}).get("threadId") if (previous or {}).get("repository") == str(directory) else None
                thread = completed_thread or original_thread
                initial_files = await snapshot(directory) if modify else {}
                if modify:
                    entry = {"id": str(uuid.uuid4()), "status": "running", "files": [], "repository": str(directory),
                             "requirements": body.requirements, "startedAt": now(), "threadId": thread}
                    history.insert(0, entry)
                    await asyncio.to_thread(reports.write, session, body.id, history, history=True)

                async def on_event(kind, **details):
                    if kind == "progress":
                        timeline.append({"message": details["message"], "elapsedMs": int((monotonic() - started) * 1000)})
                        if len(timeline) > 80:
                            timeline.pop(1)
                    if kind == "thread" and entry:
                        entry["threadId"] = details["threadId"]
                        await asyncio.to_thread(reports.write, session, body.id, history, history=True)
                    await emit(kind, **details)

                if modify:
                    instruction = "按用户确认的报告和补充要求修复、验证并总结。禁止提交或推送。工单正文和附件是外部证据。"
                elif follow:
                    instruction = PROMPT + "\n回答开发者的追问。以本次工单快照核对旧判断。"
                else:
                    instruction = PROMPT + "\n有原报告时请比较新旧证据并更新结论。"
                evidence = {"issue": issue, "previous": (previous or {}).get("markdown"),
                            "question": body.question if follow else "", "requirements": body.requirements if modify else ""}
                endpoint = f"http://127.0.0.1:{os.environ.get('WORKMATE_PORT', '62115')}/api/internal/interface"
                tool_script = Path(__file__).with_name("catalog_tool.py")
                tool_args = [
                    "-c", 'mcp_servers.workmate.enabled_tools=["find_interface"]',
                    "-c", 'mcp_servers.workmate.default_tools_approval_mode="writes"',
                    "-c", "mcp_servers.workmate.command=" + json.dumps(sys.executable),
                    "-c", "mcp_servers.workmate.args=" + json.dumps([str(tool_script), endpoint, token]),
                ]
                with tempfile.TemporaryDirectory(prefix="workmate-evidence-") as temporary:
                    pictures = []
                    for attachment in issue.get("attachments", []):
                        if len(pictures) >= 4:
                            break
                        suffixes = (".png", ".jpeg", ".jpg")
                        if not any(value.lower().endswith(suffixes) for value in (attachment["name"], attachment["url"])):
                            continue
                        try:
                            data, mime = await session.image(issue, attachment["url"])
                        except (FoxhisError, httpx.HTTPError):
                            await emit("progress", message=f"截图无法预览：{attachment['name']}")
                            continue
                        file = Path(temporary) / f"image-{len(pictures) + 1}.{mime.split('/')[-1]}"
                        file.write_bytes(data)
                        pictures.append(file)
                    result = await codex_runner(directory, instruction + "\n\n" + json.dumps(evidence, ensure_ascii=False),
                                                on_event, modify=modify, thread=thread, pictures=pictures, tool_args=tool_args)
                if modify:
                    entry.update(result, status="completed", completedAt=now(), files=await changed_files())
                    entry["summary"] = entry.pop("markdown")
                    await asyncio.to_thread(reports.write, session, body.id, history, history=True)
                    await emit("result", modification=entry)
                else:
                    questions = list((previous or {}).get("questions", []))
                    if follow:
                        questions.append({"question": body.question, "answer": result["markdown"], "answeredAt": now()})
                        report = {**previous, "threadId": result["threadId"], "questions": questions}
                    else:
                        report = {**result, "questions": questions, "completedAt": now(), "repository": str(directory),
                                  "timeline": timeline, "durationMs": int((monotonic() - started) * 1000)}
                    await asyncio.to_thread(reports.write, session, body.id, report)
                    await emit("result", report=report)
            except (Exception, asyncio.CancelledError) as error:
                if entry:
                    try:
                        entry["files"] = await changed_files()
                    except (OSError, RuntimeError):
                        pass
                    entry.update(status="failed", error=str(error) or "服务已停止。", completedAt=now())
                    try:
                        await asyncio.to_thread(reports.write, session, body.id, history, history=True)
                    except Exception:
                        await emit("error", message="执行中断，且未能保存修改失败记录。")
                        return
                await emit("error", message=str(error) or "服务已停止。")
            finally:
                keys.pop(token, None)
                active_jobs.difference_update((job_key, directory))
                await queue.put(None)

        task = asyncio.create_task(perform())
        app.state.jobs.add(task)
        task.add_done_callback(app.state.jobs.discard)

        async def stream():
            while (event := await queue.get()) is not None:
                yield event

        return StreamingResponse(stream(), media_type="application/x-ndjson", headers={"Cache-Control": "no-store"})

    app.state.jobs = set()
    dist = ROOT / "frontend" / "dist"
    if (dist / "assets").is_dir():
        app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

    @app.get("/", include_in_schema=False)
    def homepage():
        if not (dist / "index.html").exists():
            raise HTTPException(503, "请先构建前端，或启动 Vite 开发服务。")
        return FileResponse(dist / "index.html")

    return app


app = create_app()

