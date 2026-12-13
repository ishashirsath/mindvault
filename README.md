# MindVault — Personal Knowledge & AI Workspace

MindVault is a local-first personal knowledge, task management, and AI workspace built with **FastAPI**, **SQLite**, **JWT authentication**, and optional **Google Gemini** integration.

## Features

- **Tasks & Notes**: Create, update, organize, and search personal notes and tasks persisted in SQLite.
- **JWT Authentication**: Local account registration and login backed by bcrypt password hashing and HS256 JWT tokens.
- **Local Mode & Offline Fallbacks**: Works out of the box without a Gemini API key — task/note CRUD, keyword note search, and regex-based task creation from chat (e.g., `"create a task to review notes"`) remain active.
- **Optional Gemini AI**: Configure `GEMINI_API_KEY` in `.env` to enable streaming RAG chat, semantic note embeddings, and note AI actions (`summarize`, `explain`, `extract_actions`, `improve`).

## Running Locally with Python

```bash
cd mindvault
python -m venv .venv
# Windows PowerShell:
.venv\Scripts\Activate.ps1
# macOS/Linux:
# source .venv/bin/activate

pip install -r requirements.txt
cp .env.example .env
uvicorn app.main:app --reload
```

Open `http://127.0.0.1:8000` in your browser.

## Running Locally with Docker

```bash
cd mindvault
docker build -t mindvault .
docker run -p 8000:8000 --env-file .env mindvault
```

If you haven't created a `.env` file yet, you can run in Local Mode directly:

```bash
docker run -p 8000:8000 mindvault
```

## API Overview

- `GET /` — Serves the web UI (`static/index.html`)
- `GET /api/health` — Returns service status (`{"status": "ok", "app": "MindVault", "ai_configured": ...}`)
- `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`
- `GET /api/tasks`, `POST /api/tasks`, `PUT /api/tasks/{task_id}`, `DELETE /api/tasks/{task_id}`
- `GET /api/notes?q=...`, `POST /api/notes`, `PUT /api/notes/{note_id}`, `DELETE /api/notes/{note_id}`, `POST /api/notes/{note_id}/ai`
- `GET /api/chat/history`, `DELETE /api/chat/history`, `POST /api/chat/stream`
