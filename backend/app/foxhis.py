import asyncio
import json
import math
import re
from urllib.parse import urlencode, urlsplit

import httpx
from bs4 import BeautifulSoup


DEFAULT_SITE = "https://pm.foxhis.com"
PAGE_SIZE = 100
IMAGE_LIMIT = 2 * 1024 * 1024


class FoxhisError(RuntimeError):
    pass


def parse(markup):
    return BeautifulSoup(markup, "html.parser")


def text(parent, selector, default=""):
    node = parent.select_one(selector)
    return node.get_text(" ", strip=True) if node else default


def field(form, name):
    node = form.find("input", attrs={"name": name})
    return node.get("value") if node else None


def login_redirect(response):
    return urlsplit(response.headers.get("location", "")).path.rstrip("/") == "/login"


def confirmed_redirect(response, path):
    location = response.url.join(response.headers.get("location", ""))
    return response.is_redirect and location.host == response.url.host and location.path == path


class Foxhis:
    def __init__(self, site, username, password, transport=None):
        url = urlsplit(site.strip())
        if url.scheme != "https" or not url.hostname or url.username or url.password or url.path not in ("", "/") or url.query or url.fragment:
            raise FoxhisError("请输入 Foxhis 的 HTTPS 站点地址。")
        self.site = f"https://{url.netloc.lower()}"
        self.username = username.strip()
        self.password = password
        self.client = httpx.AsyncClient(
            base_url=self.site, timeout=20, transport=transport,
            headers={"User-Agent": "WorkMate Foxhis adapter"},
        )
        self.summaries = {}
        self.login_lock = asyncio.Lock()
        self.login_generation = 0

    async def login(self, after_generation=None):
        async with self.login_lock:
            if after_generation is not None and after_generation != self.login_generation:
                return
            await self._login()
            self.login_generation += 1

    async def _login(self):
        self.client.cookies.clear()
        page = await self.client.get("/login")
        page.raise_for_status()
        data = {"username": self.username, "password": self.password, "login": "登录"}
        if token := field(parse(page.text), "authenticity_token"):
            data["authenticity_token"] = token
        result = await self.client.post("/login", data=data)
        if result.is_server_error:
            result.raise_for_status()
        if result.is_redirect and result.headers.get("location") and not login_redirect(result):
            return
        if result.is_success and not re.search("登录名|Sign in with SSO", result.text):
            return
        raise FoxhisError("Foxhis 登录失败，请检查登录名和密码。")

    async def html(self, path, params=None):
        for attempt in range(2):
            generation = self.login_generation
            response = await self.client.get(path, params=params)
            if not login_redirect(response) and response.status_code != 401:
                response.raise_for_status()
                return parse(response.text)
            if attempt == 0:
                await self.login(generation)
        raise FoxhisError("Foxhis 登录会话已失效。")

    async def statuses(self):
        try:
            response = await self.client.get("/issue_statuses.json")
            response.raise_for_status()
            statuses = [item["name"] for item in response.json()["issue_statuses"] if item.get("name")]
            if statuses:
                return list(dict.fromkeys(statuses))
        except (httpx.HTTPError, KeyError, ValueError):
            pass
        page = await self.html("/issues?set_filter=1&per_page=1")
        for script in page.find_all("script"):
            if match := re.search(r"\bavailableFilters\s*=\s*(\{[^\r\n]*\})\s*;", script.get_text()):
                return list(dict.fromkeys(row[0] for row in json.loads(match[1]).get("status_id", {}).get("values", [])))
        return []

    async def account(self):
        account = await self.html("/my/account")
        profile = account.select_one("#loggedas a[href^='/users/']")
        if not profile:
            raise FoxhisError("无法确认 Foxhis 登录状态。")
        return profile["href"].split("/")[-1]

    async def assigned(self):
        user = await self.account()
        columns = ["project", "tracker", "status", "subject", "parent", "author", "start_date", "updated_on"]
        filters = ["status_id", "assigned_to_id", "project.status"]
        params = [
            *[("c[]", column) for column in columns],
            *[("f[]", name) for name in filters],
            ("op[status_id]", "o"), ("op[assigned_to_id]", "="), ("op[project.status]", "="),
            ("set_filter", "1"), ("sort", "updated_on:desc"), ("per_page", str(PAGE_SIZE)),
            ("v[status_id][]", ""), ("v[assigned_to_id][]", user), ("v[project.status][]", "1"),
        ]
        page = await self.html("/issues?" + urlencode(params))
        total = re.search(r"\(\s*\d+\s*-\s*\d+\s*/\s*(\d+)\s*\)", page.get_text(" ", strip=True))
        items = {}

        def collect(document):
            for row in document.select("tr[id^=issue-]"):
                identifier = row["id"].removeprefix("issue-")
                title = text(row, ".subject")
                if not identifier.isdecimal() or not title:
                    continue
                project = row.select_one(".project a[href^='/projects/']")
                items[identifier] = {
                    "id": identifier, "title": title, "status": text(row, ".status", "未知"),
                    "projects": [name] if (name := text(row, ".project")) else [],
                    "projectId": project["href"].split("/")[2] if project else None,
                    "creator": text(row, ".author"), "updatedAt": text(row, ".updated_on"),
                }

        collect(page)
        if total:
            for number in range(2, math.ceil(int(total[1]) / PAGE_SIZE) + 1):
                collect(await self.html("/issues?" + urlencode([*params, ("page", str(number))])))
        self.summaries = items
        return list(items.values())

    async def detail(self, identifier):
        page = await self.html(f"/issues/{identifier}")
        summary = self.summaries.get(identifier, {})
        attachments = {}
        for anchor in page.select("a[href^='/attachments/']"):
            match = re.match(r"/attachments/(download/)?(\d+)(?:/|$)", anchor["href"])
            label = anchor.get_text(strip=True)
            if not match or not label:
                continue
            candidate = {"name": label, "url": self.site + anchor["href"]}
            if match[2] not in attachments or not match[1]:
                attachments[match[2]] = candidate
        comments = []
        for journal in page.select(".journal"):
            notes = journal.select_one(".wiki")
            details = journal.select_one(".journal-details, .details")
            changes = (details.select("li") or [details]) if details else []
            content = "\n".join(filter(None, [
                notes.get_text("\n", strip=True) if notes else "",
                *(node.get_text(" ", strip=True) for node in changes),
            ]))
            if content:
                heading = journal.select_one("h3, h4") or journal
                time = heading.select_one("a[title]:not([href^='/users/']), time")
                comments.append({"author": text(heading, "a[href^='/users/']", "Foxhis 记录"),
                                 "content": content, "createdAt": time.get("title", time.get_text(strip=True)) if time else ""})
        description = page.select_one(".description .wiki")
        created = page.select_one("p.author a[title], p.author time")
        return {
            **summary, "id": identifier,
            "title": text(page, ".subject h3", summary.get("title", f"Foxhis 工单 #{identifier}")),
            "description": description.get_text("\n", strip=True) if description else "",
            "status": text(page, ".status.attribute .value, td.status", summary.get("status", "未知")),
            "projects": summary.get("projects") or [link.get_text(strip=True) for link in page.select("#header h1 a[href^='/projects/']")],
            "creator": text(page, "p.author a[href^='/users/']", summary.get("creator", "")),
            "createdAt": created.get("title", created.get_text(strip=True)) if created else "",
            "comments": comments, "attachments": list(attachments.values()),
        }

    async def image(self, issue, url):
        if not any(item["url"] == url for item in issue["attachments"]):
            raise FoxhisError("附件不属于该工单。")
        path = urlsplit(url).path
        attachment = re.fullmatch(r"/attachments/(?:download/)?(\d+)(?:/[^/]+)?/?", path)
        if not attachment:
            raise FoxhisError("附件路径无效。")
        async with self.client.stream("GET", f"/attachments/download/{attachment[1]}") as response:
            response.raise_for_status()
            data = bytearray()
            async for chunk in response.aiter_bytes():
                data.extend(chunk)
                if len(data) > IMAGE_LIMIT:
                    raise FoxhisError("截图超过 2 MiB。")
        if data.startswith(b"\x89PNG\r\n\x1a\n"):
            return bytes(data), "image/png"
        if data.startswith(b"\xff\xd8\xff"):
            return bytes(data), "image/jpeg"
        raise FoxhisError("预览仅支持 PNG 和 JPEG。")

    async def resolve(self, identifier, date, notes):
        path = f"/issues/{identifier}"
        page = await self.html(path + "/edit")
        form = page.select_one("form#issue-form")
        if not form or not (token := field(form, "authenticity_token")):
            raise FoxhisError("Foxhis 未提供可提交的工单编辑表单。")
        method = field(form, "_method")
        if method not in ("patch", "put", "PATCH", "PUT"):
            raise FoxhisError("Foxhis 工单提交方式无法识别。")
        values = {"_method": method, "authenticity_token": token, "issue[due_date]": date,
                  "issue[estimated_hours]": "1", "issue[done_ratio]": "100"}
        if notes:
            values["issue[notes]"] = notes
        if (version := field(form, "issue[lock_version]")) is not None:
            values["issue[lock_version]"] = version
        try:
            result = await self.client.post(path, files={key: (None, value) for key, value in values.items()}, headers={"Origin": self.site})
        except httpx.TransportError as error:
            raise FoxhisError("提交结果未知。请先在 Foxhis 核对，再决定是否重试。") from error
        if not confirmed_redirect(result, path):
            message = text(parse(result.text), "#errorExplanation")
            raise FoxhisError("Foxhis 未确认提交。" + (f" {message[:300]}" if message else ""))

