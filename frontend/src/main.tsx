import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { App } from "./app"
import { QaApp } from "./qa-app"
import { UserManagement } from "./user-management"
import { ProjectManagement } from "./project-management"
import "./index.css"

const { pathname, search } = window.location
const view = new URLSearchParams(search).get("view")
const Page = /^\/qa\/?$/.test(pathname) ? QaApp : view === "users" ? UserManagement : view === "projects" ? ProjectManagement : App
createRoot(document.getElementById("root")!).render(<StrictMode><Page /></StrictMode>)

