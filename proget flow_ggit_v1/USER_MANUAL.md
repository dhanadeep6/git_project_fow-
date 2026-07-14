# ProjectFlow — Multi-Git-Server Integration User Manual

## Table of Contents

1. [Overview](#overview)
2. [Architecture](#architecture)
3. [Setup & Configuration](#setup--configuration)
4. [Running Multiple Git Agent Servers](#running-multiple-git-agent-servers)
5. [Connecting a Board to a Git Agent](#connecting-a-board-to-a-git-agent)
6. [Automatic Branch Creation](#automatic-branch-creation)
7. [Git Dashboard](#git-dashboard)
8. [Task Detail — Branch Info](#task-detail--branch-info)
9. [PostgreSQL Setup (Optional)](#postgresql-setup-optional)
10. [Troubleshooting](#troubleshooting)

---

## Overview

ProjectFlow now supports **Multi-Git-Server Orchestration**. Each project board can be linked to a dedicated **Git Agent Server** pointing at a specific local Git repository. When a task is moved to "In Progress", a development branch is automatically created in the linked repository. Admins and team members can also view the full Git status, branch list, and commit history directly inside ProjectFlow's **Git Dashboard**.

---

## Architecture

```
┌─────────────────────────────────────────────────┐
│              ProjectFlow Main Server            │
│              (http://localhost:3000)             │
│                                                 │
│   Board A ──► Git Agent @ :4000 ──► Repo A      │
│   Board B ──► Git Agent @ :4001 ──► Repo B      │
│   Board C ──► Git Agent @ :4000 ──► Repo C      │
│       (same agent, different repo path)         │
└─────────────────────────────────────────────────┘
```

- **ProjectFlow Main Server** — Your task management and Kanban board.
- **Git Agent Server(s)** — Lightweight Express services that execute Git commands locally.
- Each Git Agent can serve **multiple repositories** (via the `repoPath` parameter).
- You can run **multiple Git Agents** on different ports for network-segmented projects.

---

## Setup & Configuration

### Prerequisites

- **Node.js** v18+ installed
- **Git** installed and available on `PATH`
- A local Git repository initialized (for each project you want to connect)

### 1. Install Git Agent dependencies

```bash
cd git-agent-server
npm install
```

### 2. Start the Git Agent Server

```bash
# Default port 4000
node server.js

# Or with a custom port
PORT=4001 node server.js
```

You should see:

```
🚀  Git Agent Server running on http://localhost:4000
    Health check → GET http://localhost:4000/health
```

### 3. Configure `.env` (optional)

In your main ProjectFlow `.env` file, you can add reference variables:

```env
# Git Agent Server (configure per-board in Project Settings)
# GIT_AGENT_URL=http://localhost:4000
```

> **Note**: Git server URLs are configured **per-board** in the Project Settings UI, not globally.

---

## Running Multiple Git Agent Servers

If your projects are on different machines or directories, you can run multiple agents:

**Terminal 1 — Agent for Frontend Projects:**
```bash
cd git-agent-server
PORT=4000 node server.js
```

**Terminal 2 — Agent for Backend Projects:**
```bash
cd git-agent-server
PORT=4001 node server.js
```

Then in ProjectFlow:
- "Frontend App" board → Git Server URL: `http://localhost:4000`, Repo Path: `C:/projects/frontend`
- "Backend API" board → Git Server URL: `http://localhost:4001`, Repo Path: `C:/projects/backend`

---

## Connecting a Board to a Git Agent

1. Open **ProjectFlow** in your browser.
2. Click the **Board Selector** (top-left) → **Project Settings**.
3. Scroll down to the **Git Integration** section.
4. Enter:
   - **Git Server URL**: The full URL of your Git Agent (e.g., `http://localhost:4000`)
   - **Repository Path**: The absolute path to the Git repo on the machine where the Git Agent runs (e.g., `C:/Users/open/projects/my-app`)
5. Click **Test Connection** to verify connectivity.
6. Click **Save Settings**.

Once configured, a **Git** tab will appear in the top navigation for that board.

---

## Automatic Branch Creation

When a task on a git-enabled board is moved to **"In Progress"** (via drag-and-drop or the edit modal):

1. ProjectFlow generates a branch name: `dev/task-{id}-{title-slug}`
   - Example: `dev/task-42-implement-user-login`
   - The title is slugified (lowercase, hyphens, max 40 chars)
2. ProjectFlow sends a request to the board's Git Agent server.
3. The Git Agent:
   - Checks out the default branch (main/master)
   - Creates the new branch
   - Returns the branch name and commit hash
4. The branch name is stored on the task and displayed in the Task Detail panel.

### If Branch Creation Fails

- The task's **git status** will show as "failed" with an error message.
- A **Retry Branch Creation** button will appear in the Task Detail panel.
- Common failures:
  - Git Agent server not running
  - Repository path not found
  - Branch name already exists
  - Git repo in a conflicting state (uncommitted changes on checkout)

---

## Git Dashboard

Navigate to the **Git** tab (visible only for boards with git configured) to see:

### Status Bar
- **Current Branch** — The currently checked-out branch in the repo
- **Working Tree** — Whether the repo is "Clean" or has "Modified" files
- **Branches** — Total number of local branches
- **Latest Commit** — Short hash of the most recent commit

### Working Tree Changes
If there are modified, untracked, or staged files, they appear here with color-coded badges:
- 🟡 **M** (Modified) — Changed but not staged
- 🟢 **U** (Untracked) — New files not yet tracked by git
- 🔵 **S** (Staged) — Added to the staging area

### Branches Panel
A list of all local branches with:
- The current/HEAD branch highlighted
- Last commit hash for each branch

### Commit History
A timeline of recent commits showing:
- Commit message
- Short hash (click to copy)
- Author name
- Relative timestamp

Use the **Refresh** button to reload the latest Git data.

---

## Task Detail — Branch Info

When viewing a task's detail panel (click on a task card):

- If a branch was created, you'll see:
  - The branch name in monospace font
  - A **copy** button to copy the branch name to your clipboard
  - A green "✓ Branch created successfully" status

- If creation failed:
  - A red "✗ Branch creation failed" status
  - The error message
  - A **Retry Branch Creation** button

---

## PostgreSQL Setup (Optional)

ProjectFlow defaults to SQLite. To use PostgreSQL:

### 1. Create a PostgreSQL database

```sql
CREATE DATABASE projectflow;
```

### 2. Configure environment variables in `.env`

```env
USE_POSTGRES=1
DATABASE_URL=postgresql://user:password@localhost:5432/projectflow
```

### 3. Restart ProjectFlow

```bash
npm start
```

The app will detect `USE_POSTGRES=1` and connect to PostgreSQL using `DATABASE_URL`. All tables, indices, relationships, and default users will be automatically created and seeded on startup.

---

## Troubleshooting

### "Git is not configured for this project"
→ Go to Project Settings and add a Git Server URL + Repository Path.

### "Cannot reach server" on Test Connection
→ Make sure the Git Agent is running (`cd git-agent-server && node server.js`).

### Branch creation shows "failed"
→ Check the error message. Common causes:
  - The Git Agent server was not running when the task was moved.
  - The repository path is invalid or doesn't contain a `.git` directory.
  - The branch name already exists (a previous task with the same title).

### Git Dashboard shows "Error: Connection failed"
→ The Git Agent may have crashed or stopped. Restart it and click Refresh.

### "repoPath contains invalid characters"
→ Repository paths cannot contain special shell characters like `;`, `|`, `&`, backticks, etc.

---

## Git Agent API Reference

The Git Agent Server exposes these endpoints:

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/health` | Health check → `{ status, timestamp }` |
| POST | `/create-branch` | Create a new branch → Body: `{ repoPath, branchName }` |
| GET | `/repo-info` | Get repo status → Query: `?repoPath=<path>` |
| GET | `/commits` | Get commit log → Query: `?repoPath=<path>&limit=50&branch=<name>` |
| GET | `/branches` | Get detailed branch list → Query: `?repoPath=<path>` |
| GET | `/diff` | Get current diff → Query: `?repoPath=<path>` |

All endpoints validate inputs and reject dangerous characters to prevent command injection.
