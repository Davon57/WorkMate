# WorkMate

WorkMate 是 Foxhis 工单工作台。React 前端通过 FastAPI 拉取工单、预览截图、跟进排查和查看报告。FastAPI 在本机业务 Git 仓库调用 Codex CLI。

## 启动

启动前请按下文配置 MySQL 和 `WORKMATE_DATABASE_URL`。

需要 Python 3.12 或更新版本、Node.js 22 或更新版本、Git 和可用的 Codex CLI。在项目根目录运行：

```powershell
py -3.12 -m venv backend/.venv
backend/.venv/Scripts/python.exe -m pip install -r backend/requirements.txt
npm --prefix frontend ci
npm --prefix frontend run build
Push-Location backend
.venv/Scripts/python.exe -m app
Pop-Location
```

打开 http://127.0.0.1:62115/。开发前端时可以另外执行 `npm --prefix frontend run dev`，Vite 会转发 API 请求。可用 `WORKMATE_PORT` 修改正式运行端口。Vite 开发代理默认使用 62115。

## 用户管理

启动前将 `WORKMATE_ADMIN_USERNAME` 设置为初始管理员的 Foxhis 登录名。初始管理员默认使用 `https://pm.foxhis.com`，可用 `WORKMATE_ADMIN_SITE` 指定另一个 HTTPS 站点。未配置管理员时，可在配置后重启服务完成初始化。

所有账号统一从首页使用 Foxhis 登录名和密码登录。管理员在「用户管理」中添加同站点账号、分配测试或开发角色，或停用账号。授权保存在 MySQL，初始管理员的身份由启动配置管理。修改账号授权后，该账号需要重新登录。

测试账号登录后进入 `/qa`，可以选项目并提交文字或截图。开发账号进入工单工作台。后端验证角色后才允许访问开发及用户管理接口。WorkMate 的登录表单要求本次提供 Foxhis 密码。

管理员在工单工作台的「测试项目」页面添加远端 Git 仓库、设置分支、测试连接及启停项目。配置保存在 MySQL，保存后无需重启。停用项目后，测试人员仍可查看已有对话。

启动时可以通过 `WORKMATE_QA_PROJECTS` 导入初始项目。导入只添加缺少的项目，已存在的项目以数据库配置为准。已有的本机 Git 仓库绝对路径也可以通过此方式导入。

```powershell
$env:WORKMATE_QA_PROJECTS = '{"XMS-SLIM":{"url":"https://git.example.com/SLIM/MXMS.git","branch":"dev","username":"workmate-reader"}}'
```

远端地址使用可供 Git 拉取的 HTTP、HTTPS 或 SSH URL。远端须允许服务器访问，并为运行 WorkMate 的系统用户配置只读 Git 凭据。HTTP(S) 使用 Git 的凭据助手，可配置 `username` 选定账号。SSH 使用已设置的密钥和主机指纹。URL 和项目配置中不放密码。

每次分析前，WorkMate 将远端指定分支浅同步到独立的 Git 缓存。缓存目录默认为 `~/.workmate/qa-repositories`，可用绝对路径 `WORKMATE_QA_CACHE_DIR` 覆盖。分析基于本次同步取得的 Git 提交，结果会附上提交号。远端同步失败时，页面提示管理员检查网络、凭据和分支。

测试分析由服务端的 Codex CLI 运行，测试电脑只需要浏览器。WorkMate 将相关代码片段和截图提供给 Codex。该流程关闭命令执行，分析临时文件在结束后清理。未配置项目时页面显示空列表。

分析完成后，咨询会话、问答和截图保存在 MySQL。测试人员可在侧边栏打开自己的会话并继续追问，其他账号无法访问其问答或截图。追问复用近期问答与近期截图，新截图优先。

## 迁移现有数据

- 导入旧报告时默认从原位置读取。Windows 为 `D:/WorkMate/reports`，其他系统为 `~/.workmate/board-reports`。可用绝对路径 `WORKMATE_REPORTS_DIR` 覆盖。
- Web 端按 Foxhis 站点和项目记住 Git 仓库目录。首次使用新页面时可重新选择。
- 连接 Foxhis 时可将密码保存到系统凭据库。浏览器里只保存站点、用户名和项目仓库路径。
- 分析会保留 Codex 会话 ID，点击「在 Codex 中打开」可回到同一次会话。需要修改文件时，在 Web 工单内确认目标仓库。
- 「提交处理结果」按现有行为更新计划完成日期、预估工时、完成度及备注。提交之前会显示本次写入内容。

当前服务绑定本机。测试共享入口、企业登录和跨机器部署尚未接入。

## MySQL 报告存储

FastAPI 使用 SQLAlchemy 2.x 和 PyMySQL。请先在 MySQL 创建 UTF-8 数据库，并为应用账户授予该库的 `CREATE`、`INDEX`、`REFERENCES` 和读写权限。将部署环境的密钥 `WORKMATE_DATABASE_URL` 配置为 `mysql+pymysql://用户:密码@主机:3306/数据库`。连接串中的特殊字符需做 URL 编码。启动时会创建缺少的应用表。连接串缺失或 MySQL 不可用时，FastAPI 启动会失败。

切换前，在 backend 目录使用同一个数据库配置执行：

```powershell
.venv/Scripts/python.exe -m app.mysql_reports
```

导入默认读取原报告目录，也可传入 `--source D:/WorkMate/reports`。导入在单笔事务内执行，保留原文件，并跳过数据库中已有的同工单记录。原文件只含哈希标识，因此导入保留该标识，用原 Foxhis 站点与账号登录即可查到。

React/FastAPI 看板的报告、追问和修改历史统一存入 MySQL。旧 Node 看板继续使用文件存储。Foxhis 密码、浏览器项目绑定和 Codex 原始会话沿用现有存储。看板仍按本机 Web 服务启动，执行互斥和登录会话保存在单个进程中，部署时使用单个 FastAPI 实例。

## 验证

```powershell
npm --prefix frontend run build
Push-Location backend
.venv/Scripts/python.exe -m pip install -r requirements-dev.txt
.venv/Scripts/python.exe -m pytest -q
Pop-Location
```

集成测试使用模拟 Foxhis 和 Codex 执行结果。按工单发起实际分析时，运行 FastAPI 的机器需要已登录 Codex，目标 Git 仓库需要在该机器可读。

