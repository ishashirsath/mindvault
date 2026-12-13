# MindVault

**Local-First Personal Knowledge, Task Management & Optional Gemini AI Workspace**

[![Python 3.12](https://img.shields.io/badge/Python-3.12-3776AB?style=flat&logo=python&logoColor=white)](https://www.python.org/)
[![FastAPI 0.115.6](https://img.shields.io/badge/FastAPI-0.115.6-0F766E?style=flat&logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![SQLAlchemy 2.0](https://img.shields.io/badge/SQLAlchemy-2.0.36-D71F00?style=flat)](https://www.sqlalchemy.org/)
[![Google Gemini](https://img.shields.io/badge/Google%20Gemini-google--genai%201.2-4285F4?style=flat&logo=googlegemini&logoColor=white)](https://ai.google.dev/)
[![Docker](https://img.shields.io/badge/Docker-Ready-2496ED?style=flat&logo=docker&logoColor=white)](https://www.docker.com/)
[![Deployment: Local](https://img.shields.io/badge/Deployment-Local-475569?style=flat)](#local-setup)

[Overview](#overview) · [Architecture](#architecture) · [Local Setup](#local-setup) · [Environment Variables](#environment-variables) · [API Reference](#api-reference) · [Project Structure](#project-structure)

---

## Overview

MindVault is a self-hosted workspace combining authenticated task management, searchable markdown notes, and a Retrieval-Augmented Generation (RAG) assistant built with **FastAPI**, **SQLAlchemy**, **SQLite**, and the **Google GenAI SDK**.

It is designed around graceful degradation: every core feature works offline in **Local Mode** with zero external API keys, and seamlessly upgrades to vector search, streaming RAG answers, and AI note transformations once `GEMINI_API_KEY` is configured.

### Capabilities

| Mode | Active Features |
| --- | --- |
| **Local Mode** (No API key) | JWT registration/login (`bcrypt` + HS256), task & note CRUD, SQLite persistence, case-insensitive keyword note search, and regex-based chat task extraction (`create a task...`, `add task...`, `remind me to...`). |
| **Gemini AI Mode** (`GEMINI_API_KEY` set) | Streaming Server-Sent Events (SSE) RAG chat (`gemini-2.5-flash-lite`), vector note embeddings (`text-embedding-004`) with NumPy cosine similarity search, LLM-structured task extraction, and Note AI actions (`summarize`, `explain`, `extract_actions`, `improve`). |

---

## Architecture

```mermaid
flowchart TD
    UI["Static SPA (static/index.html)"] -->|REST + Bearer JWT + SSE| API["FastAPI App (app/main.py :8000)"]
    API --> AUTH["JWT Auth (app/auth.py)"]
    API --> ORM["SQLAlchemy 2.0 Models"]
    ORM --> DB[("SQLite (mindvault.db)")]
    API --> AI{"GEMINI_API_KEY Set?"}
    AI -->|No — Local Mode| LOCAL["Keyword Search + Regex Task Parser"]
    AI -->|Yes — AI Mode| GEM["Gemini 2.5 Flash Lite + text-embedding-004"]
    GEM --> RAG["build_rag_context (Tasks + Top-5 Notes)"]
```

---

## Tech Stack

| Layer | Technology | Version |
| --- | --- | --- |
| Web Framework | FastAPI & Uvicorn | `fastapi==0.115.6`, `uvicorn[standard]==0.34.0` |
| Database & ORM | SQLAlchemy & SQLite | `sqlalchemy==2.0.36` |
| Validation | Pydantic | `pydantic==2.10.4` |
| Security | `python-jose`, `passlib`, `bcrypt` | `3.3.0`, `1.7.4`, `4.2.1` |
| AI & Vector Math | `google-genai`, NumPy | `google-genai==1.2.0`, `numpy==2.2.1` |
| Frontend | Static HTML / CSS / Vanilla JS | Served from `static/` |
| Container | Docker (`python:3.12-slim`) | Exposes port `8000` |

---

## Local Setup

### Option A: Python Virtual Environment

```bash
git clone https://github.com/ishashirsath/mindvault.git
cd mindvault

python -m venv .venv
# Windows PowerShell:
.venv\Scripts\Activate.ps1
# macOS / Linux:
# source .venv/bin/activate

pip install -r requirements.txt
cp .env.example .env
uvicorn app.main:app --reload
```

Open `http://127.0.0.1:8000` in your browser. Interactive FastAPI OpenAPI docs are also available at `http://127.0.0.1:8000/docs`.

### Option B: Docker

```bash
git clone https://github.com/ishashirsath/mindvault.git
cd mindvault
docker build -t mindvault .

# Local Mode (no .env required):
docker run -p 8000:8000 mindvault

# With .env (Gemini AI enabled):
docker run -p 8000:8000 --env-file .env mindvault
```

---

## Environment Variables

Defined in [`.env.example`](.env.example):

| Variable | Default / Example | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` | `your_gemini_api_key_here` | Optional Google Gemini key; leaving unset or placeholder activates Local Mode |
| `JWT_SECRET` | `change_this_to_a_secure_local_secret` | Secret key used to sign HS256 JWT tokens |
| `DATABASE_URL` | `sqlite:///./mindvault.db` | SQLAlchemy database connection string |

---

## API Reference

| Group | Method & Endpoint | Purpose |
| --- | --- | --- |
| UI & Health | `GET /`, `GET /api/health` | Serve web UI and report service status (`ai_configured` boolean) |
| Auth | `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me` | Account creation, token login, and current user inspection |
| Tasks | `GET/POST /api/tasks`, `PUT/DELETE /api/tasks/{task_id}` | Task CRUD (`priority`: `LOW`/`MEDIUM`/`HIGH`, `status`: `TODO`/`IN_PROGRESS`/`DONE`, `due_date`) |
| Notes | `GET /api/notes?q=...`, `POST /api/notes`, `PUT/DELETE /api/notes/{note_id}` | Note CRUD with semantic/keyword search and auto-embedding on create/update |
| Note AI | `POST /api/notes/{note_id}/ai` | Run `summarize`, `explain`, `extract_actions`, or `improve` on a note |
| Chat | `GET/DELETE /api/chat/history`, `POST /api/chat/stream` | Retrieve/clear history and stream SSE responses with automatic task detection |

---

## Project Structure

```text
mindvault/
├── app/
│   ├── ai_service.py     # Embeddings, cosine similarity search, RAG prompt builder, Gemini streaming & offline fallbacks
│   ├── auth.py           # bcrypt password hashing and HS256 JWT validation
│   ├── database.py       # SQLAlchemy engine, session factory, Base
│   ├── main.py           # FastAPI routes, SSE streaming, static asset serving
│   └── models.py         # User, Task, Note, ChatMessage ORM models
├── static/
│   ├── index.html
│   ├── styles.css
│   ├── app.js
│   └── favicon.svg
├── Dockerfile
├── requirements.txt
└── .env.example
```

---

Maintained by [Isha Shirsath](https://github.com/ishashirsath) · [Repository](https://github.com/ishashirsath/mindvault)
