import json
import subprocess
from copy import deepcopy
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import httpx
import pytest
from fastapi.testclient import TestClient

from app.foxhis import Foxhis
from app.main import create_app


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


def test_startup_requires_mysql_configuration(monkeypatch):
    monkeypatch.delenv("WORKMATE_DATABASE_URL", raising=False)
    with pytest.raises(RuntimeError, match="WORKMATE_DATABASE_URL"):
        with TestClient(create_app()):
            pass


@pytest.fixture
def workmate(tmp_path):
    state = {"description": "Pad 上点击确认没有反应。", "writes": [], "prompts": [], "expired": True}
    repository = tmp_path / "repository"
    repository.mkdir()
    subprocess.run(["git", "init", "--quiet", str(repository)], check=True)

    def upstream(request):
        path = request.url.path

        def html(content):
            return httpx.Response(200, headers=html_headers, text=content)

        html_headers = {"content-type": "text/html; charset=utf-8"}
        if path == "/login":
            if request.method == "GET":
                return html('<input name="authenticity_token" value="test-token">')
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
                        f'<div class="description"><div class="wiki">{state["description"]}</div></div>'
                        '<a href="/attachments/1/screenshot.png">确认按钮</a><a href="/attachments/2/large.png">大截图</a>')
        if path == "/attachments/1/screenshot.png":
            return httpx.Response(200, content=b"\x89PNG\r\n\x1a\nfixture")
        if path == "/attachments/2/large.png":
            return httpx.Response(200, content=b"x" * (2 * 1024 * 1024 + 1))
        if path == "/search":
            return html('<a href="/issues/4321">XOP函数 API123</a>')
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
        assert Path(folder) == repository
        assert len(pictures) == 1 and pictures[0].read_bytes().startswith(b"\x89PNG")
        assert tool_args and "mcp_servers.workmate" in tool_args[1]
        state["prompts"].append((thread, prompt))
        await emit("progress", message="正在检查仓库")
        await emit("thread", threadId=THREAD)
        if modify:
            (folder / "sample.txt").write_text(str(len(state["prompts"])), encoding="utf-8")
            if "模拟失败" in prompt:
                raise RuntimeError("模拟失败")
        return {"threadId": THREAD, "markdown": "**检查完成**", "model": "fixture"}

    app = create_app(lambda *args: Foxhis(*args, transport=httpx.MockTransport(upstream)),
                     codex, report_store=MemoryReports())
    with TestClient(app) as client:
        yield client, repository, state


def login(client, username="fixture"):
    return client.post("/api/login", json={"site": SITE, "username": username, "password": "fixture"})


def test_workflow(workmate):
    client, repository, state = workmate
    assert client.post("/api/detail", json=TICKET).status_code == 401
    assert login(client).json()["items"][0]["projectId"] == "front"
    assert client.post("/api/statuses").json() == {"statuses": ["新建", "待验证"]}
    issue = client.post("/api/detail", json=TICKET).json()
    assert issue["creator"] == "测试甲"
    assert issue["createdAt"] == "2026-12-01 14:20"
    assert issue["comments"][0]["content"] == "完成度变为 100"
    assert issue["report"] is None
    assert client.post("/api/image", json={**TICKET, "attachmentUrl": issue["attachments"][0]["url"]}).json()["image"].startswith("data:image/png;base64,")
    assert client.post("/api/image", json={**TICKET, "attachmentUrl": issue["attachments"][1]["url"]}).status_code == 400
    assert client.post("/api/image", json={**TICKET, "attachmentUrl": SITE + "/attachments/3/private.png"}).status_code == 400

    lookup = {"method": "xmsopen.accounts.xopgetFeeCode", "version": "1.0"}
    result = client.post("/api/interface", json=lookup).json()
    assert result["status"] == "matched"
    assert result["definitions"][0]["requestFields"][0]["required"] is True
    assert client.post("/api/interface", json={**lookup, "version": "2.0"}).json()["status"] == "version_mismatch"

    events = decode(client.post("/api/analyze", json={**TICKET, "repository": str(repository)}))
    assert events[-1]["type"] == "result"
    assert events[-1]["report"]["threadId"] == THREAD
    report = client.post("/api/detail", json=TICKET).json()["report"]
    assert report["timeline"] and report["markdown"] == "**检查完成**"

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

