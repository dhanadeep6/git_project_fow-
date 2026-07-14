# 🚀 ProjectFlow — Setup Guide

> Premium, self-hosted Kanban project manager with automated AI-powered daily reports via Ollama and multi-server Git agent orchestration.

---

## 📋 Prerequisites

| Requirement | Version | Purpose |
|---|---|---|
| **Node.js** | v18+ (LTS recommended) | Backend runtime |
| **npm** | v9+ (bundled with Node) | Package manager |
| **Git** | v2.30+ | Version control (required for Git Agent) |
| **Ollama** *(optional)* | Latest | Local LLM for AI reports |
| **PostgreSQL** *(optional)* | v14+ | Persistent relational database |

### Install Node.js

1. Download from [https://nodejs.org](https://nodejs.org) (LTS version)
2. Run the installer, check "Add to PATH"
3. Verify:
   ```bash
   node --version    # Should print v18.x or higher
   npm --version     # Should print 9.x or higher
   ```

### Install Ollama *(optional — for AI-powered reports)*

1. Download from [https://ollama.com/download](https://ollama.com/download)
2. Install and start the Ollama service
3. Pull a model:
   ```bash
   ollama pull llama3
   # or
   ollama pull mistral
   ```
4. Verify it's running:
   ```bash
   curl http://localhost:11434/api/version
   ```

> **Note**: The app works fully without Ollama. If Ollama is unavailable, reports will be generated with a well-structured fallback from raw logs (no AI summary).

---

## ⚡ Quick Start

```bash
# 1. Navigate to the project directory
cd C:\Users\open\Desktop\Project_flow

# 2. Install dependencies (pure JS SQLite — no native build steps required!)
npm install

# 3. Start the server
npm start
```

Open your browser to **http://localhost:3000** 🎉

---

## 🗂️ Directory Structure

```
Project_flow/
├── .env                        # Configuration (port, Ollama, DB toggle, Git Agent)
├── .env.example                # Example environment configuration
├── package.json                # Dependencies & scripts
├── server.js                   # Express entry point
├── SETUP.md                    # This setup guide
├── USER_MANUAL.md              # User manual & Git integration guide
│
├── db/
│   ├── init.js                 # Database adapter (SQLite/PostgreSQL), schema & seeds
│   └── data.db                 # SQLite database (auto-created when USE_POSTGRES=0)
│
├── routes/
│   ├── auth.js                 # Login, logout, session management
│   ├── boards.js               # Board CRUD & settings API
│   ├── tasks.js                # Task CRUD, subtasks, verification & git branches
│   ├── logs.js                 # Activity log API
│   ├── reports.js              # Reports listing & AI generation API
│   ├── notes.js                # Shared notes / pinned messages API
│   ├── notifications.js        # User notification API
│   ├── performance.js          # Performance summary & analytics API
│   └── audit.js                # Audit trail API
│
├── scheduler/
│   ├── nightly-report.js       # Cron job (per-board schedule) + Ollama integration
│   └── task-reminders.js       # Daily overdue / due-tomorrow email reminders
│
├── utils/
│   └── mailer.js               # Nodemailer SMTP email utility
│
├── reports/                    # Generated markdown reports (auto-created)
│   └── <BoardName>/Report_YYYY-MM-DD.md
│
├── git-agent-server/           # Standalone Git agent microservice
│   ├── package.json            # Git agent dependencies
│   └── server.js               # Git agent Express entry point (default port 4000)
│
└── public/
    ├── index.html              # Main Kanban UI + login page
    ├── index.css               # Ultra-premium dark-mode design system
    └── app.js                  # Frontend logic (drag-drop, API, etc.)
```

---

## 👤 Default User Accounts

The app ships with **6 pre-configured user accounts**, seeded on first run:

| Username | Password | Display Name |
|----------|----------|--------------|
| `admin` | `admin123` | Admin |
| `alice` | `alice123` | Alice |
| `bob` | `bob123` | Bob |
| `charlie` | `charlie123` | Charlie |
| `diana` | `diana123` | Diana |
| `evan` | `evan123` | Evan |

> ⚠️ **Change these passwords** in a real deployment by updating `db/init.js` before first run, or directly in the `data.db` SQLite file.

---

## ⚙️ Configuration

All settings are in the `.env` file:

```env
# Server port (default: 3000)
PORT=3000

# Ollama LLM endpoint
OLLAMA_URL=http://localhost:11434

# Ollama model to use for report generation
OLLAMA_MODEL=llama3

# Database Selection (0 = SQLite, 1 = PostgreSQL)
USE_POSTGRES=0

# PostgreSQL connection string (used only if USE_POSTGRES=1)
DATABASE_URL=postgresql://user:password@localhost:5432/projectflow

# Git Agent Server URL (used by boards with Git integration enabled)
GIT_AGENT_URL=http://localhost:4000
```

### 🐘 PostgreSQL *(optional)*

By default, ProjectFlow uses an embedded SQLite database (`db/data.db`) that requires zero configuration (when `USE_POSTGRES` is set to `0` or omitted). If you prefer a full relational database:

1. Install PostgreSQL v14+ and create a database:
   ```sql
   CREATE DATABASE projectflow;
   ```
2. Enable Postgres and set the connection string in your `.env` file:
   ```env
   USE_POSTGRES=1
   DATABASE_URL=postgresql://user:password@localhost:5432/projectflow
   ```
3. Restart the server — tables, relationships, and indices will be auto-created on first startup.

> **Tip**: SQLite is perfectly fine for small teams. PostgreSQL is recommended when you need concurrent multi-user writes or plan to scale beyond a single machine.

### 🌐 LAN Access

The server binds to `0.0.0.0`, so it's accessible from any device on your local network:

```
http://<your-computer-ip>:3000
```

Find your IP:
- **Windows**: `ipconfig` → look for IPv4 Address
- **Mac/Linux**: `ifconfig` or `ip addr`

---

## 🔧 Git Agent Server Setup

The **Git Agent Server** is a lightweight microservice that gives every ProjectFlow board its own Git-powered version control. It runs as a standalone Express server alongside the main application.

### 1. Install Dependencies

```bash
cd git-agent-server
npm install
```

### 2. Start the Server

```bash
node server.js
```

The Git Agent starts on **port 4000** by default.

### 3. Running Multiple Instances

If you need to run several Git Agent instances (e.g., one per repository or team), launch each on a different port:

```powershell
# PowerShell
$env:PORT=4001; node server.js
```

```bash
# Bash / Linux / macOS
PORT=4001 node server.js
```

### 4. Connect a Board to Git Agent

1. Open the board you want to integrate with Git.
2. Navigate to **Project Settings → Git Integration**.
3. Enter the **Git Agent URL** (e.g., `http://localhost:4000`) and the **repository path** on disk.
4. Click **Test Connection** to verify.
5. Click **Save** — the board's Git tab will now display commits, branches, and diffs.

> **Tip**: Each board can point to a different Git Agent instance or repository, enabling multi-project orchestration from a single ProjectFlow dashboard.

---

## 🔧 API Reference

All endpoints (except login) require the `Authorization: Bearer <token>` header.

### Authentication

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/auth/login` | Login with `{ username, password }` → returns `{ token, user }` |
| POST | `/api/auth/logout` | Invalidate session |
| GET | `/api/auth/me` | Get current user |
| GET | `/api/auth/users` | List all users (for assignment) |

### Boards

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/boards` | List boards visible to the current user |
| POST | `/api/boards` | Create a new board `{ name, description, type }` |
| PUT | `/api/boards/:id` | Update board settings |
| DELETE | `/api/boards/:id` | Delete a board (admin only) |
| PUT | `/api/boards/:id/approve` | Approve a pending board (admin only) |
| PUT | `/api/boards/:id/reject` | Reject a pending board (admin only) |

### Tasks

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/tasks` | List tasks (`?status=`, `?board_id=`, `?priority=`, `?search=`) |
| GET | `/api/tasks/stats` | Task statistics (counts by status) |
| GET | `/api/tasks/overdue` | List overdue tasks |
| GET | `/api/tasks/pending-verification` | Tasks awaiting verification |
| POST | `/api/tasks` | Create task `{ title, description, status, assigned_to, board_id }` |
| PUT | `/api/tasks/:id` | Update task fields |
| PUT | `/api/tasks/:id/verify` | Verify a completed task |
| PUT | `/api/tasks/:id/send-back` | Send task back for revision |
| DELETE | `/api/tasks/:id` | Delete task |
| GET | `/api/tasks/:id/subtasks` | List subtasks for a task |
| POST | `/api/tasks/:id/subtasks` | Add a subtask |
| PUT | `/api/tasks/:id/subtasks/:sid` | Update a subtask |
| DELETE | `/api/tasks/:id/subtasks/:sid` | Delete a subtask |
| POST | `/api/tasks/:id/create-git-branch` | Manually create/retry git branch |

### Notes

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/notes?board_id=` | List notes for a board |
| POST | `/api/notes` | Create a note `{ board_id, content }` |
| DELETE | `/api/notes/:id` | Delete a note |

### Notifications

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/notifications` | List notifications for the current user |
| PUT | `/api/notifications/:id/read` | Mark a notification as read |
| PUT | `/api/notifications/read-all` | Mark all notifications as read |

### Performance

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/performance/summary?board_id=` | Performance analytics summary |

### Audit

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/audit?limit=` | Audit trail entries |

### Activity Logs

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/logs` | All logs (optional `?date=YYYY-MM-DD`) |
| GET | `/api/logs/today` | Today's logs only |

### Reports

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/reports` | List generated reports |
| GET | `/api/reports/:filename` | Read a specific report |
| POST | `/api/reports/generate` | Manually trigger report generation |

### Git Agent Server

> These endpoints are served by the Git Agent microservice (default `http://localhost:4000`).

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/health` | Health check — returns server status |
| POST | `/create-branch` | Create a new git branch from main/master |
| GET | `/repo-info` | Repository status, branches, and working tree changes |
| GET | `/commits` | Commit history returned as JSON |
| GET | `/branches` | Detailed branch list with metadata |
| GET | `/diff` | Current unstaged diff output |

---

## 🤖 Automated Reports

### Nightly Schedule
A `node-cron` job runs every night at **11:30 PM** (23:30).

### What it does:
1. Collects all activity logs from the current day
2. Sends them to your local Ollama instance with this prompt:
   > *"Analyze these logs and provide a concise summary of today's progress, highlighting completed tasks, bottlenecks, and suggested priorities for tomorrow."*
3. Saves the AI-generated summary as `reports/Report_YYYY-MM-DD.md`
4. If Ollama is unavailable, generates a structured fallback report from raw logs

### Manual Trigger
Click **"⚡ Generate Now"** in the Reports tab, or call:
```bash
curl -X POST http://localhost:3000/api/reports/generate \
  -H "Authorization: Bearer <your-token>"
```

---

## 🎨 Features

- **🏗️ Kanban Board** — Drag-and-drop task cards between To Do, In Progress, and Done
- **👥 Team Members** — 6 pre-seeded user accounts with login, roles, and task assignment
- **📋 Personal & Official Boards** — Personal boards bypass approval and verification; official boards support full admin workflows
- **✅ Task Verification** — Admin/verifier approval flow with send-back and comments
- **📝 Subtasks** — Break tasks into subtasks with individual completion tracking
- **📜 Activity Logging** — Every action is logged with user, timestamp, and details
- **📊 AI Reports** — Nightly per-board Ollama-powered summaries saved as Markdown
- **🔗 Git Integration** — Multi-server Git agent orchestration with auto branch creation, visual dashboard with commit history, branch management, and working tree visualization
- **📌 Shared Notes** — Board-level notes with copy button and collapsible long messages
- **🔔 Notifications** — In-app notification system for task assignments, verifications, and more
- **📈 Performance Analytics** — Per-user and per-board performance summaries
- **🔍 Audit Trail** — Full audit log of all administrative actions
- **📧 Email Notifications** — SMTP-based email alerts for task reminders and daily reports
- **🐘 PostgreSQL Support** — Seamless switch between SQLite and PostgreSQL via `USE_POSTGRES` env variable
- **🌙 Deep Dark Mode** — Premium glassmorphism UI with smooth animations, rich gradients, and fluid typography
- **⌨️ Keyboard Shortcuts** — `N` for new task, `Esc` to close modals
- **📱 Responsive** — Works gracefully on desktop, tablet, and mobile displays

---

## 🛠️ Troubleshooting

| Issue | Solution |
|-------|----------|
| Ollama connection refused | Make sure Ollama is running: `ollama serve` |
| PowerShell script error | Run: `Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned` before `npm install` |
| Port already in use | Change `PORT` in `.env` |
| Login not working | Delete `db/data.db` and restart `npm start` to re-seed users |
| Git Agent connection refused | Make sure the Git Agent server is running (`cd git-agent-server && node server.js`) |
| Branch creation failed | Check the error message in the task detail panel for specifics |
| Git tab not showing | Configure Git integration in **Project Settings** first |
| PostgreSQL connection refused | Verify PostgreSQL is running and `DATABASE_URL` in `.env` is correct |
| Switching back to SQLite | Set `USE_POSTGRES=0` in `.env` and restart — the SQLite `data.db` file will be used |

---

## 📦 Dependencies

### Main Application

| Package | Version | Purpose |
|---------|---------|---------|
| `express` | ^4.21.2 | HTTP server & routing |
| `sql.js` | ^1.11.0 | Pure JavaScript SQLite implementation |
| `pg` | ^8.22.0 | PostgreSQL client (used when `USE_POSTGRES=1`) |
| `node-cron` | ^3.0.3 | Cron-style task scheduler |
| `dotenv` | ^16.4.7 | Environment variable loading |
| `nodemailer` | ^8.0.7 | SMTP email notifications |
| `helmet` | ^8.1.0 | Security HTTP headers |
| `compression` | ^1.8.1 | Gzip response compression |

### Git Agent Server

| Package | Version | Purpose |
|---------|---------|---------|
| `express` | ^4.21.2 | HTTP server & routing |
| `cors` | ^2.8.5 | Cross-origin resource sharing |

---

*Built with ❤️ for local-network teams who want simple, self-hosted project management with integrated Git automation.*
