import asyncio
import base64
import json
import logging
import os
import re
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
from sqlalchemy.exc import IntegrityError

from . import catalog, qa
from .foxhis import DEFAULT_SITE, Foxhis, FoxhisError
from .runner import FOLLOWUP_PROMPT, INVESTIGATION_RULES, PROMPT, repository_root, run_codex, snapshot
from .mysql_reports import MySQLReports
from .qa_history import QaHistory
from .qa_projects import QaProjects
from .users import Users


Identifier = Annotated[str, StringConstraints(pattern=r"^[0-9]{1,20}$")]
ShortText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2048)]
ROOT = Path(__file__).resolve().parents[2]
COOKIE = "workmate_session"


def now():
    return datetime.now(timezone.utc).isoformat()


class Login(BaseModel):
    site: ShortText = DEFAULT_SITE
    username: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=190)]
    password: SecretStr


class UserAccess(BaseModel):
    username: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=190)]
    role: Literal["qa", "developer"]
    enabled: bool


class QaQuestion(BaseModel):
    conversationId: uuid.UUID | None = None
    requestId: uuid.UUID | None = None
    project: ShortText
    text: Annotated[str, StringConstraints(strip_whitespace=True, max_length=4000)] = ""
    images: list[Annotated[str, StringConstraints(max_length=qa.ENCODED_IMAGE_LIMIT)]] = Field(
        default_factory=list, max_length=qa.IMAGE_COUNT,
    )


class QaConversation(BaseModel):
    id: uuid.UUID


class RemoteProject(BaseModel):
    url: ShortText
    branch: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=250)]
    username: Annotated[str, StringConstraints(strip_whitespace=True, max_length=190)] = ""

    def repository(self):
        try:
            return qa.remote_repository(self.url, self.branch, self.username or None)
        except ValueError as error:
            raise HTTPException(400, str(error)) from error


class ProjectStatus(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    enabled: bool


class ProjectAccess(RemoteProject, ProjectStatus):
    editing: bool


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
    platform: Literal["xop", "mxop"] = "xop"


def create_app(foxhis_factory=Foxhis, codex_runner=run_codex, *, report_store=None, user_store=None,
               qa_store=None):
    sessions = {}
    keys = {}
    active_jobs = set()
    active_writes = {}
    qa_lock = asyncio.Lock()
    reports = report_store
    users = user_store
    qa_history = qa_store
    qa_projects_store = None

    @asynccontextmanager
    async def lifespan(_):
        nonlocal reports, users, qa_history, qa_projects_store
        if report_store is None:
            database_url = os.environ.get("WORKMATE_DATABASE_URL")
            if not database_url:
                raise RuntimeError("请配置 WORKMATE_DATABASE_URL，WorkMate 需要连接 MySQL。")
            reports = MySQLReports(database_url)
        if qa_store is None:
            qa_history = QaHistory(reports.engine)
        qa_projects_store = QaProjects(qa_history.engine)
        if user_store is None:
            users = Users(reports.engine, os.environ.get("WORKMATE_ADMIN_SITE", DEFAULT_SITE),
                          os.environ.get("WORKMATE_ADMIN_USERNAME", ""))
        try:
            if report_store is None:
                await asyncio.to_thread(reports.initialize)
            admin_site = os.environ.get("WORKMATE_ADMIN_SITE", DEFAULT_SITE).rstrip("/").lower()
            await asyncio.to_thread(qa_projects_store.seed, admin_site, qa.configured_projects())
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

    def session_role(session=Depends(signed_in)):
        role = users.role(session.site, session.username.lower())
        if role not in ("admin", "developer", "qa"):
            raise HTTPException(403, "此账号已停用或未分配 WorkMate 权限。")
        return role

    async def developer_session(session=Depends(signed_in), role=Depends(session_role)):
        if session not in sessions.values():
            raise HTTPException(401, "账号会话已失效，请重新登录。")
        if role not in ("admin", "developer"):
            raise HTTPException(403, "此操作需要开发权限。")
        return session

    def administrator_session(session=Depends(signed_in), role=Depends(session_role)):
        if role != "admin":
            raise HTTPException(403, "此操作需要管理员权限。")
        return session

    async def qa_session(session=Depends(signed_in), role=Depends(session_role)):
        if role not in ("qa", "admin"):
            raise HTTPException(403, "此操作需要测试权限。")
        if session not in sessions.values():
            raise HTTPException(401, "账号会话已失效，请重新登录。")
        return session

    @app.post("/api/qa/projects")
    def qa_projects(session=Depends(qa_session)):
        return {"projects": qa_projects_store.enabled_names(session.site)}

    @app.post("/api/admin/qa-projects")
    def list_qa_projects(session=Depends(administrator_session)):
        return qa_projects_store.list(session.site)

    @app.post("/api/admin/qa-projects/check")
    async def check_qa_project(body: RemoteProject, _=Depends(administrator_session)):
        try:
            return {"commit": await qa.check_remote(body.repository())}
        except ValueError as error:
            raise HTTPException(400, str(error)) from error
        except qa.RemoteSyncError as error:
            raise HTTPException(503, str(error)) from error

    @app.post("/api/admin/qa-projects/save")
    async def save_qa_project(body: ProjectAccess, session=Depends(administrator_session)):
        repository = body.repository()
        try:
            await qa.validate_branch(repository)
            saved = await asyncio.to_thread(qa_projects_store.save, session.site, body.name,
                                            repository, body.enabled, body.editing)
        except ValueError as error:
            raise HTTPException(400, str(error)) from error
        except IntegrityError as error:
            raise HTTPException(409, "该项目已存在，请从列表编辑。") from error
        if not saved:
            raise HTTPException(404, "项目不存在。")
        return await asyncio.to_thread(qa_projects_store.list, session.site)

    @app.post("/api/admin/qa-projects/status")
    def set_qa_project_status(body: ProjectStatus, session=Depends(administrator_session)):
        if not qa_projects_store.set_enabled(session.site, body.name, body.enabled):
            raise HTTPException(404, "项目不存在。")
        return qa_projects_store.list(session.site)

    @app.post("/api/qa/conversations")
    def qa_conversations(session=Depends(qa_session)):
        return qa_history.list(session.site, session.username.lower())

    @app.post("/api/qa/conversation")
    def qa_conversation(body: QaConversation, session=Depends(qa_session)):
        result = qa_history.get(session.site, session.username.lower(), str(body.id))
        if result is None:
            raise HTTPException(404, "咨询会话不存在。")
        return result

    @app.get("/api/qa/screenshot/{identifier}")
    def qa_screenshot(identifier: uuid.UUID, session=Depends(qa_session)):
        image = qa_history.image(session.site, session.username.lower(), str(identifier))
        if image is None:
            raise HTTPException(404, "截图不存在。")
        extension, content = image
        mime = {"png": "image/png", "jpg": "image/jpeg", "webp": "image/webp"}[extension]
        return Response(content, media_type=mime, headers={
            "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
        })

    @app.post("/api/qa/ask")
    async def qa_ask(body: QaQuestion, session=Depends(qa_session)):
        repository = await asyncio.to_thread(qa_projects_store.active_repository, session.site, body.project)
        if not repository:
            raise HTTPException(400, "请选择已经配置的项目。")
        if not body.text and not body.images:
            raise HTTPException(400, "请输入问题或添加截图。")
        try:
            images = [qa.image_data(item) for item in body.images]
        except ValueError as error:
            raise HTTPException(400, str(error)) from error
        if qa_lock.locked():
            raise HTTPException(409, "服务端正在分析另一个问题，请稍后再试。")
        async with qa_lock:
            owner = (session.site, session.username.lower())
            identifier = str(body.conversationId) if body.conversationId else None
            request_id = str(body.requestId) if body.requestId else None
            if request_id:
                completed = await asyncio.to_thread(qa_history.completed_request, *owner, request_id)
                if completed:
                    return await asyncio.to_thread(qa_history.get, *owner, completed)
            previous = []
            if identifier:
                conversation = await asyncio.to_thread(qa_history.get, *owner, identifier)
                if conversation is None:
                    raise HTTPException(404, "咨询会话不存在。")
                if conversation["project"] != body.project:
                    raise HTTPException(400, "请在原项目中继续咨询，或新建会话。")
                previous = conversation["turns"][-4:]
            prior_image_ids = [image_id for turn in previous for image_id in turn["images"]]
            available = qa.IMAGE_COUNT - len(images)
            prior_images = []
            if available:
                for image_id in prior_image_ids[-available:]:
                    image = await asyncio.to_thread(qa_history.image, *owner, image_id)
                    if image is not None:
                        prior_images.append(image)
            try:
                result = await qa.analyze(codex_runner, repository, body.project, body.text,
                                          prior_images + images, previous=previous,
                                          previous_image_count=len(prior_images))
            except qa.RemoteSyncError as error:
                raise HTTPException(503, str(error)) from error
            except (OSError, RuntimeError) as error:
                logging.getLogger(__name__).warning("QA analysis failed (%s).", type(error).__name__)
                raise HTTPException(503, "服务端分析失败，请联系 WorkMate 管理员。") from error
            if session not in sessions.values():
                raise HTTPException(401, "账号会话已失效，请重新登录。")
            return await asyncio.to_thread(qa_history.append, *owner, identifier, body.project,
                                           body.text, result["markdown"], images, now(), request_id)

    @app.post("/api/session")
    def current_session(session=Depends(signed_in), role=Depends(session_role)):
        return {"site": session.site, "username": session.username, "role": role}

    @app.post("/api/users")
    def list_users(session=Depends(administrator_session)):
        return users.list(session.site)

    @app.post("/api/users/save")
    async def save_user(body: UserAccess, session=Depends(administrator_session)):
        username = body.username.lower()
        if users.is_owner(session.site, username):
            raise HTTPException(409, "初始管理员由本机配置管理。")
        if any(key[0] == session.site and key[1].lower() == username
               for key in active_jobs if isinstance(key, tuple)):
            raise HTTPException(409, "该账号有 Codex 任务正在执行，请等待任务结束。")
        if any((writer.site, writer.username.lower()) == (session.site, username)
               for writer in active_writes.values()):
            raise HTTPException(409, "该账号正在提交处理结果，请等待提交结束。")
        # Serialize updates with login and job admission in this single-process service.
        users.save(session.site, username, body.role, body.enabled)
        clients = []
        for token, other in tuple(sessions.items()):
            if (other.site, other.username.lower()) == (session.site, username):
                clients.append(sessions.pop(token).client)
        await asyncio.gather(*(client.aclose() for client in clients), return_exceptions=True)
        return await asyncio.to_thread(users.list, session.site)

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
        site = body.site.rstrip("/").lower()
        username = body.username.lower()
        role = await asyncio.to_thread(users.role, site, username)
        if role not in ("admin", "developer", "qa"):
            raise HTTPException(403, "此账号已停用或未分配 WorkMate 权限。")
        password = body.password.get_secret_value()
        if not password:
            raise HTTPException(400, "请输入 Foxhis 密码。")
        candidate = foxhis_factory(body.site, body.username, password)
        stage = "账号密码验证"
        try:
            await candidate.login()
            stage = "账号身份确认"
            await candidate.account()
            if await asyncio.to_thread(users.role, candidate.site, username) != role:
                raise HTTPException(403, "账号权限已变更，请重新登录。")
        except httpx.HTTPStatusError as error:
            await candidate.client.aclose()
            raise HTTPException(502, f"Foxhis {stage}请求返回 HTTP {error.response.status_code}。") from error
        except httpx.TimeoutException as error:
            await candidate.client.aclose()
            raise HTTPException(504, f"等待 Foxhis {stage}响应超时。") from error
        except BaseException:
            await candidate.client.aclose()
            raise
        if old_session := sessions.get(request.cookies.get(COOKIE)):
            if any(key[:2] == (old_session.site, old_session.username) for key in active_jobs if isinstance(key, tuple)):
                await candidate.client.aclose()
                raise HTTPException(409, "有 Codex 任务正在执行，请等待任务结束。")
            sessions.pop(request.cookies.get(COOKIE), None)
            await old_session.client.aclose()
        token = secrets.token_urlsafe(32)
        sessions[token] = candidate
        response.set_cookie(COOKIE, token, httponly=True, samesite="strict")
        return {"site": candidate.site, "username": candidate.username, "role": role}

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
    async def items(session=Depends(developer_session), role=Depends(session_role)):
        return {"site": session.site, "role": role,
                "items": await asyncio.to_thread(decorate, session, await session.assigned())}

    @app.post("/api/statuses")
    async def statuses(session=Depends(developer_session)):
        return {"statuses": await session.statuses()}

    @app.post("/api/detail")
    async def detail(body: Ticket, session=Depends(developer_session)):
        issue = await session.detail(body.id)
        report = await asyncio.to_thread(reports.read, session, body.id)
        history = await asyncio.to_thread(reports.read, session, body.id, history=True)
        if (session.site, session.username, body.id) not in active_jobs:
            history = [{**item, "status": "interrupted"} if item.get("status") == "running" else item for item in history]
        return {**issue, "site": session.site, "report": report, "modifications": history,
                "progress": queue_status(session, body.id, report, history)}

    @app.post("/api/repository")
    async def repository(body: Repository, _=Depends(developer_session)):
        try:
            return {"path": str(await repository_root(body.repository))}
        except (OSError, RuntimeError) as error:
            raise HTTPException(400, str(error)) from error

    @app.post("/api/image")
    async def image(body: Image, session=Depends(developer_session)):
        payload, mime = await session.image(await session.detail(body.id), body.attachmentUrl)
        return {"image": f"data:{mime};base64,{base64.b64encode(payload).decode('ascii')}"}

    @app.post("/api/interface")
    async def lookup(body: Lookup, session=Depends(developer_session)):
        if not (body.id.strip() or body.method.strip()):
            raise HTTPException(422, "请输入接口编号或方法名。")
        return await catalog.find(session, body.id.strip(), body.method.strip(), body.version.strip(), platform=body.platform)

    @app.post("/api/internal/interface", include_in_schema=False)
    async def internal_lookup(body: Lookup, authorization: str = Header(default="")):
        access = keys.get(authorization.removeprefix("Bearer "))
        if not access:
            raise HTTPException(401, "接口查询授权已失效。")
        session, record = access
        if not (body.id.strip() or body.method.strip()):
            raise HTTPException(422, "请输入接口编号或方法名。")
        result = await catalog.find(session, body.id.strip(), body.method.strip(), body.version.strip())
        status = result["status"]
        labels = {"matched": "接口契约已匹配", "not_found": "接口目录无匹配记录",
                  "version_unknown": "接口调用版本未提供", "version_mismatch": "目录未找到调用版本",
                  "method_mismatch": "接口方法不匹配", "ambiguous": "接口目录存在多份定义"}
        terms = (body.id.strip(), body.method.strip(), body.version.strip())
        query = " · ".join(term for term in terms if re.fullmatch(r"[\w.\-]{1,120}", term))
        versions = ", ".join(sorted({item["version"] for item in result["candidates"]
                                     if re.fullmatch(r"[\w.\-]{1,24}", item["version"])}))
        if versions and status != "matched":
            query = f"{query} · 目录版本 {versions}" if query else f"目录版本 {versions}"
        await record("progress", message=labels[status], detail=query, outcome="ok" if status == "matched" else "warning")
        return result

    @app.post("/api/resolve")
    async def resolve_issue(body: Resolve, session=Depends(developer_session)):
        current_date = datetime.now(ZoneInfo("Asia/Shanghai")).date().isoformat()
        if body.dueDate != current_date:
            raise HTTPException(409, "日期已变化，请刷新后重新确认。")
        key = session.site, body.id
        if key in active_writes:
            raise HTTPException(409, "此工单正在提交。")
        active_writes[key] = session
        try:
            await session.resolve(body.id, body.dueDate, body.notes.strip())
            return {"saved": True}
        finally:
            active_writes.pop(key, None)

    @app.post("/api/{action}")
    async def execute(action: Literal["analyze", "follow-up", "modify"], body: Job, session=Depends(developer_session)):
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
        if session not in sessions.values():
            raise HTTPException(401, "账号会话已失效，请重新登录。")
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
                        timeline.append({**details, "elapsedMs": int((monotonic() - started) * 1000)})
                        if len(timeline) > 80:
                            timeline.pop(1)
                        details = timeline[-1]
                    if kind == "thread" and entry:
                        entry["threadId"] = details["threadId"]
                        await asyncio.to_thread(reports.write, session, body.id, history, history=True)
                    await emit(kind, **details)

                keys[token] = session, on_event
                if modify:
                    instruction = "按用户确认的报告和补充要求修复、验证并总结。禁止提交或推送。\n" + INVESTIGATION_RULES
                elif follow:
                    instruction = FOLLOWUP_PROMPT
                else:
                    instruction = PROMPT + "\n优先回答用户随本次分析提供的问题。有原报告时对比直接相关的新旧证据。"
                evidence = {"issue": issue, "previous": (previous or {}).get("markdown"),
                            "conversation": (previous or {}).get("questions", []),
                            "question": body.question if not modify else "", "requirements": body.requirements if modify else ""}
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
                            await on_event("progress", message="截图无法预览", detail=attachment["name"], outcome="warning")
                            continue
                        file = Path(temporary) / f"image-{len(pictures) + 1}.{mime.split('/')[-1]}"
                        file.write_bytes(data)
                        pictures.append(file)
                    result = await codex_runner(directory, instruction + "\n\n" + json.dumps(evidence, ensure_ascii=False),
                                                on_event, modify=modify, thread=thread, pictures=pictures, tool_args=tool_args)
                if modify:
                    entry.update(result, status="completed", completedAt=now(), files=await changed_files(),
                                 timeline=timeline, durationMs=int((monotonic() - started) * 1000))
                    entry["summary"] = entry.pop("markdown")
                    await asyncio.to_thread(reports.write, session, body.id, history, history=True)
                    await emit("result", modification=entry)
                else:
                    questions = list((previous or {}).get("questions", []))
                    if follow:
                        questions.append({"question": body.question, "answer": result["markdown"], "answeredAt": now()})
                        report = {**previous, "threadId": result["threadId"], "questions": questions}
                    else:
                        analyses = list((previous or {}).get("analyses", []))
                        if previous:
                            analyses.append({key: value for key, value in previous.items() if key not in ("analyses", "questions")})
                        report = {**result, "questions": questions, "completedAt": now(), "repository": str(directory),
                                  "question": body.question, "analyses": analyses,
                                  "timeline": timeline, "durationMs": int((monotonic() - started) * 1000)}
                    await asyncio.to_thread(reports.write, session, body.id, report)
                    await emit("result", report=report)
            except (Exception, asyncio.CancelledError) as error:
                if token in keys:
                    await on_event("progress", message="本次执行中断", detail=str(error) or "服务已停止。", outcome="warning")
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

    @app.get("/qa", include_in_schema=False)
    @app.get("/", include_in_schema=False)
    def homepage():
        if not (dist / "index.html").exists():
            raise HTTPException(503, "请先构建前端，或启动 Vite 开发服务。")
        return FileResponse(dist / "index.html")

    return app


app = create_app()
