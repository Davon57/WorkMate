import asyncio
import re

from .foxhis import text

SLIM_PROJECTS = ("XMS-XOP", "XMS-SLIM", "MXOP移动开放平台")


def normalize(method):
    segments = method.strip().lower().split(".")
    segments[-1] = segments[-1].removeprefix("xop")
    return ".".join(segments)


def sections(description):
    values = {}
    def is_heading(node):
        name = getattr(node, "name", None) or ""
        if re.fullmatch(r"h[1-6]", name):
            return True
        if name != "p":
            return False
        children = node.find_all(recursive=False)
        return (len(children) == 1 and children[0].name in ("strong", "b")
                and children[0].get_text(strip=True) == node.get_text(strip=True))

    headings = description.find_all(is_heading)
    for heading in headings:
        labels = []
        for node in heading.next_siblings:
            if is_heading(node):
                break
            if getattr(node, "name", None):
                labels.append(node)
        values[heading.get_text(strip=True).rstrip("：:")] = labels
    return values


def definition(page, site, number):
    description = page.select_one(".description")
    if not description or not re.search("XOP函数|XOP类别", page.get_text(" ", strip=True), re.I):
        return None
    values = sections(description)

    def value(key):
        return " ".join(node.get_text(" ", strip=True) for node in values.get(key, []))

    def notes(key):
        return "\n".join(node.get_text(" ", strip=True) for node in values.get(key, []) if not node.select_one("tr"))

    if not all(value(key) for key in ("ID", "名称", "版本")):
        return None
    def fields(key):
        rows = [row for node in values.get(key, []) for row in node.select("tr")]
        result = []
        for row in rows[1:]:
            cells = [cell.get_text(" ", strip=True) for cell in row.find_all(["td", "th"])]
            if cells and cells[0]:
                cells += [""] * 5
                result.append({"name": cells[0], "required": cells[1].lower() in ("true", "是", "必需", "必填"),
                               "type": cells[2], "description": cells[3], "example": cells[4] or None})
        return result

    project_name = text(page, "#project-jump-box-current, .project-jump-box-current, .current-project, #header h1, h1")
    names = [node.get_text(" ", strip=True) for node in page.select("#project-jump-box-current, .project-jump-box-current, .current-project, h1")]
    project = next((item for name in names for item in SLIM_PROJECTS if name.lower().replace(" ", "").endswith(item.lower())), project_name)
    return {
        "issueId": number, "url": f"{site}/issues/{number}", "status": text(page, ".status .value, td.status"),
        "project": project, "id": value("ID"), "name": value("名称"), "version": value("版本"),
        "title": text(page, ".subject h3"),
        "implementationVersion": value("实现"), "description": value("描述"),
        "requestNotes": notes("请求参数"), "responseNotes": notes("响应结果"),
        "requestFields": fields("请求参数"), "responseFields": fields("响应结果"),
    }


async def find(foxhis, identifier="", method="", version="", *, platform=None):
    normalized = normalize(method)
    query = identifier or (normalized if platform else normalized.split(".")[-1])
    if not query:
        raise ValueError("请输入接口编号或方法名。")

    async def search(term, path="/search"):
        result = await foxhis.html(path, {"q": term, "scope": "", "all_words": "1", "issues": "1"})
        numbers = list(dict.fromkeys(
            match[1] for link in result.select("a[href^='/issues/']")
            if (match := re.fullmatch(r"/issues/(\d+)(?:[?#].*)?", link["href"]))
            and "XOP函数" in (link.get_text(" ", strip=True) + link.parent.get_text(" ", strip=True))
        ))[:20]
        pages = await asyncio.gather(*(foxhis.html(f"/issues/{number}") for number in numbers))
        return filter(None, (definition(page, foxhis.site, number) for page, number in zip(pages, numbers)))

    def in_scope(item):
        if platform:
            is_mxop = bool(re.search("mxop", f'{item["project"]} {item["name"]}', re.I))
            return is_mxop == (platform == "mxop")
        return item["project"] in SLIM_PROJECTS

    def select(items):
        return [
            item for item in items
            if in_scope(item) and (
                item["id"].lower() == identifier.lower() if identifier else (
                    normalize(item["name"]) == normalized if "." in normalized
                    else normalize(item["name"]).split(".")[-1] == normalized
                )
            )
        ]

    searched = [query]
    candidates = select(await search(query))
    if platform == "xop" and not any(not version or item["version"] == version for item in candidates):
        candidates.extend(select(await search(query, "/projects/xms-xop/search")))
        candidates = list({item["issueId"]: item for item in candidates}.values())
    fallback = normalized.split(".")[-1] if platform else normalized
    if not identifier and fallback != query and not any(not version or item["version"] == version for item in candidates):
        searched.append(fallback)
        candidates.extend(select(await search(fallback)))
        candidates = list({item["issueId"]: item for item in candidates}.values())
    versioned = [item for item in candidates if version and item["version"] == version]
    matches = [item for item in versioned if "." not in normalized or normalize(item["name"]) == normalized]
    status = ("not_found" if not candidates else "version_unknown" if not version else
              "version_mismatch" if not versioned else "method_mismatch" if not matches else
              "ambiguous" if len(matches) != 1 else "matched")
    return {"status": status, "searched": searched, "definitions": matches if status == "matched" else [], "candidates": candidates}

