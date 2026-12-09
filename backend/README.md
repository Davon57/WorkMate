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

## 迁移现有数据

- 导入旧报告时默认从原位置读取。Windows 为 `D:/WorkMate/reports`，其他系统为 `~/.workmate/board-reports`。可用绝对路径 `WORKMATE_REPORTS_DIR` 覆盖。
- Web 端按 Foxhis 站点和项目记住 Git 仓库目录。首次使用新页面时可重新选择。
- 连接 Foxhis 时可将密码保存到系统凭据库。浏览器里只保存站点、用户名和项目仓库路径。
- 分析会保留 Codex 会话 ID，点击「在 Codex 中打开」可回到同一次会话。需要修改文件时，在 Web 工单内确认目标仓库。
- 「提交处理结果」按现有行为更新计划完成日期、预估工时、完成度及备注。提交之前会显示本次写入内容。

当前服务绑定本机。测试共享入口、企业登录和跨机器部署尚未接入。

## MySQL 报告存储

FastAPI 使用 SQLAlchemy 2.x 和 PyMySQL。请先在 MySQL 创建 UTF-8 数据库并给应用账户授予建表及读写权限。将部署环境的密钥 `WORKMATE_DATABASE_URL` 配置为 `mysql+pymysql://用户:密码@主机:3306/数据库`。连接串中的特殊字符需做 URL 编码。启动时会创建 `workmate_reports` 表。连接串缺失或 MySQL 不可用时，FastAPI 启动会失败。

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

