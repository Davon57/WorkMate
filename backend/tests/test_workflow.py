import asyncio
from copy import deepcopy
import json
import subprocess
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.pool import StaticPool

from app.foxhis import Foxhis
from app import qa
from app.main import create_app
from app.mysql_reports import Base
from app.qa_history import QaHistory


SITE = "https://fixture.example"
TICKET = {"id": "1234"}
THREAD = "12345678-1234-4123-8123-123456789abc"


def decode(response):
    assert response.status_code == 200, response.text
    return [json.loads(line) for line in response.text.splitlines()]


class MemoryReports:
    def __init__(self):
        self.records = {}

    def read(self, session, identifier, history=False):
        key = session.site, session.username, identifier, history
        return deepcopy(self.records.get(key, [] if history else None))

    def write(self, session, identifier, payload, history=False):
        key = session.site, session.username, identifier, history
        self.records[key] = deepcopy(payload)


class MemoryUsers:
    def __init__(self):
        self.records = {"different-user": {"role": "developer", "enabled": True}}

    def is_owner(self, site, username):
        return (site, username) == (SITE, "fixture")

    def role(self, site, username):
        if self.is_owner(site, username):
            return "admin"
        record = self.records.get(username, {}) if site == SITE else {}
        return record.get("role") if record.get("enabled") else None

    def list(self, site):
        return [{"username": username, **access} for username, access in self.records.items()]

    def save(self, site, username, role, enabled):
        self.records[username] = {"role": role, "enabled": enabled}


def test_startup_requires_mysql_configuration(monkeypatch):
    monkeypatch.delenv("WORKMATE_DATABASE_URL", raising=False)
    with pytest.raises(RuntimeError, match="WORKMATE_DATABASE_URL"):
        with TestClient(create_app()):
            pass


@pytest.fixture
def workmate(tmp_path, monkeypatch):
    state = {"description": "Pad 上点击确认没有反应。", "writes": [], "prompts": [], "expired": True}
    repository = tmp_path / "repository"
    repository.mkdir()
    subprocess.run(["git", "init", "--quiet", str(repository)], check=True)
    monkeypatch.setenv("WORKMATE_ADMIN_SITE", SITE)
    monkeypatch.setenv("WORKMATE_QA_PROJECTS", json.dumps({"测试项目": str(repository)}))

    def upstream(request):
        path = request.url.path

        def html(content):
            return httpx.Response(200, headers=html_headers, text=content)

        html_headers = {"content-type": "text/html; charset=utf-8"}
        if path == "/login":
            if request.method == "GET":
                return html('<input name="authenticity_token" value="test-token">')
            if state.get("login_unavailable"):
                return httpx.Response(500)
            return httpx.Response(302, headers={"location": "/my/account", "set-cookie": "session=valid"})
        assert request.headers.get("cookie") == "session=valid"
        if path == "/my/account":
            return html('<div id="loggedas"><a href="/users/7">fixture</a></div>')
        if path == "/issues":
            if request.url.params.get("per_page") == "1":
                return html('<script>var availableFilters = {"status_id":{"values":[["新建","1"],["待验证","2"]]}};</script>')
            return html('<table><tr id="issue-1234"><td class="project"><a href="/projects/front">前台</a></td>'
                        '<td class="status">待验证</td><td class="subject">Pad 确认</td></tr></table>')
        if path == "/issues/1234" and request.method == "POST":
            state["writes"].append(request.content.decode())
            return httpx.Response(302, headers={"location": "/issues/1234"})
        if path == "/issues/1234":
            if state["expired"]:
                state["expired"] = False
                return httpx.Response(302, headers={"location": "/login?back_url=issue"})
            return html('<div class="subject"><h3>Pad 确认</h3></div><p class="author"><a href="/users/7">测试甲</a>'
                        '<a title="2026-12-01 14:20">之前</a></p>'
                        '<div class="journal"><h4><a href="/users/7">测试甲</a></h4>'
                        '<ul class="details"><li>完成度变为 100</li></ul></div>'
                        '<div class="journal"><h3><a href="/users/8">测试乙</a></h3>'
                        '<ul class="journal-details"><li>父任务从 #123 变更为 #456</li></ul></div>'
                        '<div class="journal"><h4><a href="/users/9">测试丙</a></h4>'
                        '<ul class="details"><li>指派给测试丙</li></ul><div class="wiki">已确认</div></div>'
                        f'<div class="description"><div class="wiki">{state["description"]}</div></div>'
                        '<a href="/attachments/1">screenshot.png</a><a href="/attachments/2/large.png">大截图</a>')
        if path == "/attachments/download/1":
            return httpx.Response(200, content=b"\x89PNG\r\n\x1a\nfixture")
        if path == "/attachments/download/2":
            return httpx.Response(200, content=b"x" * (2 * 1024 * 1024 + 1))
        if path == "/search":
            if request.url.params.get("q") == "A0067":
                return html("")
            return html('<a href="/issues/4321">XOP函数 API123</a>')
        if path == "/projects/xms-xop/search":
            return html('<a href="/issues/52153">XOP函数 A0067</a>')
        if path == "/issues/52153":
            return html('<h1>XMS-XOP</h1><h2>XOP函数</h2><div class="description">'
                        '<h3>ID</h3><p>A0067</p><h3>名称</h3><p>xmsopen.accounts.settleMultipleAccounts</p>'
                        '<h3>版本</h3><p>1.0.1</p></div>')
        if path == "/issues/4321":
            return html('<h1>XMS-XOP</h1><h2>XOP函数</h2><table><tr><td class="status">新建</td></tr></table>'
                        '<div class="description"><h3>ID</h3><p>API123</p><h3>名称</h3><p>xmsopen.accounts.getFeeCode</p>'
                        '<h3>版本</h3><p>1.0</p><h3>请求参数</h3><table><tr><th>字段</th></tr>'
                        '<tr><td>hotel</td><td>必填</td><td>string</td><td>酒店</td></tr></table></div>')
        if path == "/issues/1234/edit":
            return html('<form id="issue-form"><input name="_method" value="patch">'
                        '<input name="authenticity_token" value="token"><input name="issue[lock_version]" value="7"></form>')
        return httpx.Response(404)

    async def codex(folder, prompt, emit, *, modify, thread, pictures, tool_args):
        if "--ephemeral" in tool_args:
            assert Path(folder) != repository
            assert not modify and thread is None and "shell_tool" in tool_args
            assert pictures[0].read_bytes().startswith(b"\x89PNG\r\n\x1a\n")
            state["prompts"].append((thread, prompt))
            return {"markdown": "**检查完成**"}
        assert Path(folder) == repository
        assert len(pictures) == 1 and pictures[0].read_bytes().startswith(b"\x89PNG")
        assert tool_args and "mcp_servers.workmate" in tool_args[1]
        state["prompts"].append((thread, prompt))
        await emit("progress", message="已检查仓库文件", detail="sample.txt")
        await emit("thread", threadId=THREAD)
        if modify:
            (folder / "sample.txt").write_text(str(len(state["prompts"])), encoding="utf-8")
            if "模拟失败" in prompt:
                raise RuntimeError("模拟失败")
        return {"threadId": THREAD, "markdown": "**检查完成**", "model": "fixture"}

    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    app = create_app(lambda *args: Foxhis(*args, transport=httpx.MockTransport(upstream)),
                     codex, report_store=MemoryReports(), user_store=MemoryUsers(), qa_store=QaHistory(engine))
    try:
        with TestClient(app) as client:
            yield client, repository, state
    finally:
        engine.dispose()


def login(client, username="fixture"):
    return client.post("/api/login", json={"site": SITE, "username": username, "password": "fixture"})


def test_reports_foxhis_login_failure(workmate):
    client, _, state = workmate
    state["login_unavailable"] = True
    response = login(client)
    assert response.status_code == 502
    assert response.json()["detail"] == "Foxhis 账号密码验证请求返回 HTTP 500。"
    assert client.post("/api/session").status_code == 401


def test_roles_and_revocation(workmate):
    client, _, _ = workmate
    assert login(client, "unassigned").status_code == 403
    assert client.post("/api/login", json={"site": SITE, "username": "fixture", "password": ""}).status_code == 400
    assert login(client).json()["role"] == "admin"
    admin_cookie = client.cookies["workmate_session"]
    tester = {"username": "tester", "role": "qa", "enabled": True}
    assert client.post("/api/users/save", json={**tester, "username": "fixture"}).status_code == 409
    assert client.post("/api/users/save", json=tester).status_code == 200
    client.cookies.clear()
    assert login(client, "tester").json()["role"] == "qa"
    tester_cookie = client.cookies["workmate_session"]
    assert client.post("/api/session").json()["role"] == "qa"
    for endpoint, body in (
        ("items", {}), ("detail", TICKET), ("repository", {"repository": "."}),
        ("interface", {"id": "A0067"}), ("analyze", TICKET), ("modify", TICKET),
        ("resolve", {**TICKET, "dueDate": "2026-12-10", "confirmed": True}),
        ("users", {}), ("users/save", tester),
    ):
        assert client.post(f"/api/{endpoint}", json=body).status_code == 403

    client.cookies.clear()
    client.cookies.set("workmate_session", admin_cookie)
    assert client.post("/api/users/save", json={**tester, "enabled": False}).status_code == 200
    client.cookies.clear()
    client.cookies.set("workmate_session", tester_cookie)
    assert client.post("/api/session").status_code == 401
    assert login(client, "tester").status_code == 403

    assert login(client, "different-user").json()["role"] == "developer"
    assert client.post("/api/items").status_code == 200
    assert client.post("/api/users").status_code == 403


def test_qa_project_allowlist_and_screenshot(workmate):
    client, repository, state = workmate
    (repository / "checkout.ts").write_text("const checkout = 'ready';", encoding="utf-8")
    subprocess.run(["git", "add", "checkout.ts"], cwd=repository, check=True)
    subprocess.run(["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test",
                    "commit", "-qm", "fixture"], cwd=repository, check=True)
    assert login(client).status_code == 200
    assert client.post("/api/users/save", json={"username": "tester", "role": "qa", "enabled": True}).status_code == 200
    assert login(client, "tester").status_code == 200
    assert client.post("/api/qa/projects").json() == {"projects": ["测试项目"]}
    assert client.post("/api/qa/ask", json={"project": str(repository), "text": "checkout"}).status_code == 400
    assert client.post("/api/qa/ask", json={"project": "测试项目", "images": ["not an image"]}).status_code == 400
    payload = {"project": "测试项目", "text": "checkout 为什么没有反应？", "images": ["iVBORw0KGgo="],
               "requestId": "7e86af298e744bfb87a3eea42e2fa6c6"}
    response = client.post("/api/qa/ask", json=payload)
    assert response.status_code == 200, response.text
    conversation = response.json()
    revision = subprocess.check_output(["git", "rev-parse", "--short=12", "HEAD"], cwd=repository).decode().strip()
    assert conversation["turns"][0]["answer"] == f"**检查完成**\n\n代码版本：`{revision}`"
    assert "const checkout = 'ready';" in state["prompts"][-1][1]
    assert client.post("/api/qa/ask", json=payload).json() == conversation
    assert len(state["prompts"]) == 1
    identifier = conversation["id"]
    screenshot = conversation["turns"][0]["images"][0]
    image_url = f"/api/qa/screenshot/{screenshot}"
    assert client.get(image_url).content == b"\x89PNG\r\n\x1a\n"
    assert client.post("/api/qa/conversations").json()[0]["id"] == identifier
    response = client.post("/api/qa/ask", json={"conversationId": identifier, "project": "测试项目", "text": "接下来怎么验证？"})
    assert response.status_code == 200, response.text
    assert [turn["question"] for turn in response.json()["turns"]] == [payload["text"], "接下来怎么验证？"]
    assert payload["text"] in state["prompts"][-1][1]
    client.cookies.clear()
    assert login(client).status_code == 200
    assert client.post("/api/qa/conversations").json() == []
    assert client.post("/api/qa/conversation", json={"id": identifier}).status_code == 404
    assert client.get(image_url).status_code == 404
    assert client.post("/api/qa/ask", json={"conversationId": identifier, "project": "测试项目", "text": "追问"}).status_code == 404


def test_qa_remote_repository_pins_fetched_branch(tmp_path, monkeypatch):
    url = "https://git.example.test/team/product.git"
    monkeypatch.setenv("WORKMATE_QA_PROJECTS", json.dumps({"Product": {"url": url, "branch": "dev"}}))
    monkeypatch.setenv("WORKMATE_QA_CACHE_DIR", str(tmp_path))
    revision = "cafebabe" * 5
    calls = []

    async def git(directory, *args, **options):
        calls.append(args)
        if args == ("init", "--bare"):
            (directory / "HEAD").touch()
        if "fetch" in args:
            assert options["env"]["GIT_TERMINAL_PROMPT"] == "0"
        if args == ("rev-parse", "refs/workmate/source^{commit}"):
            return revision.encode()
        return b""

    monkeypatch.setattr(qa, "git", git)
    remote = qa.configured_projects()["Product"]
    root, commit = asyncio.run(qa.repository_revision(remote))
    assert root.parent == tmp_path
    assert commit == revision
    assert calls[-2][-3:] == ("--", url, "+refs/heads/dev:refs/workmate/source")
    asyncio.run(qa.repository_revision(remote))
    assert calls.count(("init", "--bare")) == 1
    assert sum("fetch" in call for call in calls) == 2

    async def fail_fetch(directory, *args, **options):
        if "fetch" in args:
            raise RuntimeError("fetch failed")
        return await git(directory, *args, **options)

    monkeypatch.setattr(qa, "git", fail_fetch)
    with pytest.raises(qa.RemoteSyncError):
        asyncio.run(qa.repository_revision(remote))


def test_admin_manages_qa_projects(workmate, monkeypatch):
    client, _, _ = workmate
    endpoint = "/api/admin/qa-projects"
    assert client.post(endpoint).status_code == 401
    assert login(client).status_code == 200
    project = {"name": "远端项目", "url": "https://git.example.test/team/product.git",
               "branch": "dev", "username": "reader", "enabled": True, "editing": False}
    assert client.post(endpoint + "/save", json={**project, "branch": "dev:invalid"}).status_code == 400
    assert client.post(endpoint + "/save", json={**project, "url": "https://user:secret@git.example.test/team/product.git"}).status_code == 400

    async def check_remote(repository):
        assert repository == qa.RemoteRepository(project["url"], "dev", "reader")
        return "cafebabe" * 5

    monkeypatch.setattr(qa, "check_remote", check_remote)
    assert client.post(endpoint + "/check", json=project).json() == {"commit": "cafebabe" * 5}
    saved = client.post(endpoint + "/save", json=project)
    assert saved.status_code == 200, saved.text
    assert client.post(endpoint + "/save", json=project).status_code == 409
    assert client.post("/api/qa/projects").json() == {"projects": ["测试项目", "远端项目"]}
    assert client.post(endpoint + "/save", json={**project, "editing": True, "branch": "release"}).status_code == 200
    assert next(row for row in client.post(endpoint).json() if row["name"] == project["name"])["branch"] == "release"
    assert client.post(endpoint + "/status", json={"name": project["name"], "enabled": False}).status_code == 200
    assert client.post("/api/qa/projects").json() == {"projects": ["测试项目"]}
    assert client.post("/api/qa/ask", json={"project": project["name"], "text": "测试"}).status_code == 400
    assert client.post("/api/users/save", json={"username": "tester", "role": "qa", "enabled": True}).status_code == 200
    assert login(client, "tester").status_code == 200
    assert client.post(endpoint).status_code == 403
    assert client.post(endpoint + "/check", json=project).status_code == 403
    assert client.post(endpoint + "/save", json=project).status_code == 403
    assert client.post(endpoint + "/status", json={"name": project["name"], "enabled": True}).status_code == 403


def test_workflow(workmate):
    client, repository, state = workmate
    assert client.post("/api/detail", json=TICKET).status_code == 401
    assert login(client).json()["role"] == "admin"
    assert client.post("/api/items").json()["items"][0]["projectId"] == "front"
    assert client.post("/api/statuses").json() == {"statuses": ["新建", "待验证"]}
    issue = client.post("/api/detail", json=TICKET).json()
    assert issue["creator"] == "测试甲"
    assert issue["createdAt"] == "2026-12-01 14:20"
    assert [(entry["author"], entry["content"]) for entry in issue["comments"]] == [
        ("测试甲", "完成度变为 100"),
        ("测试乙", "父任务从 #123 变更为 #456"),
        ("测试丙", "已确认\n指派给测试丙"),
    ]
    assert issue["report"] is None
    assert client.post("/api/image", json={**TICKET, "attachmentUrl": issue["attachments"][0]["url"]}).json()["image"].startswith("data:image/png;base64,")
    assert client.post("/api/image", json={**TICKET, "attachmentUrl": issue["attachments"][1]["url"]}).status_code == 400
    assert client.post("/api/image", json={**TICKET, "attachmentUrl": SITE + "/attachments/3/private.png"}).status_code == 400

    lookup = {"method": "xmsopen.accounts.xopgetFeeCode", "version": "1.0"}
    result = client.post("/api/interface", json=lookup).json()
    assert result["status"] == "matched"
    assert result["definitions"][0]["requestFields"][0]["required"] is True
    assert client.post("/api/interface", json={**lookup, "version": "2.0"}).json()["status"] == "version_mismatch"
    scoped = client.post("/api/interface", json={"id": "A0067", "version": "1.0.1"}).json()
    assert scoped["definitions"][0]["issueId"] == "52153"

    events = decode(client.post("/api/analyze", json={**TICKET, "repository": str(repository)}))
    assert events[-1]["type"] == "result"
    assert events[-1]["report"]["threadId"] == THREAD
    report = client.post("/api/detail", json=TICKET).json()["report"]
    assert report["timeline"] and report["markdown"] == "**检查完成**"
    assert any(step.get("detail") == "sample.txt" for step in report["timeline"])

    state["description"] = "录屏已经确认按钮进入加载状态。"
    payload = {**TICKET, "reportCompletedAt": report["completedAt"], "question": "下一步查哪里？"}
    follow = decode(client.post("/api/follow-up", json=payload))[-1]["report"]
    assert follow["questions"][0]["question"] == payload["question"]
    assert state["prompts"][-1][0] == THREAD
    assert "录屏已经确认" in state["prompts"][-1][1]

    modification = {**payload, "repository": str(repository), "requirements": "补充错误提示"}
    assert client.post("/api/modify", json=modification).status_code == 409
    assert decode(client.post("/api/modify", json={**modification, "confirmed": True}))[-1]["modification"]["files"] == ["sample.txt"]
    assert decode(client.post("/api/modify", json={**modification, "confirmed": True, "requirements": "模拟失败"}))[-1]["type"] == "error"
    history = client.post("/api/detail", json=TICKET).json()["modifications"]
    assert [item["status"] for item in history] == ["failed", "completed"]
    assert history[0]["files"] == ["sample.txt"]
    rerun = decode(client.post("/api/analyze", json={
        **TICKET, "repository": str(repository), "question": "再检查一次布局",
    }))[-1]["report"]
    assert rerun["question"] == "再检查一次布局"
    assert rerun["analyses"][0]["completedAt"] == report["completedAt"]
    assert rerun["questions"] == follow["questions"]
    assert "再检查一次布局" in state["prompts"][-1][1]
    assert login(client, "different-user").status_code == 200
    assert client.post("/api/detail", json=TICKET).json()["report"] is None


def test_confirmed_writeback_and_cross_origin(workmate):
    client, _, state = workmate
    login(client)
    payload = {**TICKET, "dueDate": datetime.now(ZoneInfo("Asia/Shanghai")).date().isoformat(), "notes": "已验证"}
    assert client.post("/api/resolve", json=payload).status_code == 422
    assert client.post("/api/resolve", json={**payload, "confirmed": True, "dueDate": "2000-01-01"}).status_code == 409
    assert client.post("/api/resolve", json={**payload, "confirmed": True}, headers={"origin": "https://untrusted.example"}).status_code == 403
    assert state["writes"] == []
    assert client.post("/api/resolve", json={**payload, "confirmed": True}).json() == {"saved": True}
    assert 'name="issue[done_ratio]"' in state["writes"][0]
    assert 'name="issue[lock_version]"' in state["writes"][0]
    assert "已验证" in state["writes"][0]

