# WorkMate

WorkMate 是 Foxhis 工单工作台。React 前端通过 FastAPI 拉取工单、预览截图、跟进排查和查看报告。FastAPI 在本机业务 Git 仓库调用 Codex CLI。

## 启动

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

- 报告默认继续读取原位置。Windows 为 `D:/WorkMate/reports`，其他系统为 `~/.workmate/board-reports`。可用绝对路径 `WORKMATE_REPORTS_DIR` 覆盖。
- Web 端按 Foxhis 站点和项目记住 Git 仓库目录。首次使用新页面时可重新选择。
- 连接 Foxhis 时可将密码保存到系统凭据库。浏览器里只保存站点、用户名和项目仓库路径。
- 分析会保留 Codex 会话 ID，点击「在 Codex 中打开」可回到同一次会话。需要修改文件时，在 Web 工单内确认目标仓库。
- 「提交处理结果」按现有行为更新计划完成日期、预估工时、完成度及备注。提交之前会显示本次写入内容。

当前服务绑定本机。测试共享入口、企业登录和跨机器部署尚未接入。

## 验证

```powershell
npm --prefix frontend run build
Push-Location backend
.venv/Scripts/python.exe -m pip install -r requirements-dev.txt
.venv/Scripts/python.exe -m pytest -q
Pop-Location
```

集成测试使用模拟 Foxhis 和 Codex 执行结果。按工单发起实际分析时，运行 FastAPI 的机器需要已登录 Codex，目标 Git 仓库需要在该机器可读。

