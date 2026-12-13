import json
from pathlib import Path
from typing import Optional
from fastapi import Depends, FastAPI, HTTPException, Query, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from .ai_service import (
    generate_embedding,
    is_ai_configured,
    maybe_extract_task_action,
    run_note_ai_action,
    semantic_search_notes,
    stream_chat_response,
)
from .auth import create_access_token, get_current_user, hash_password, verify_password
from .database import Base, engine, get_db
from .models import ChatMessage, Note, Task, User

Base.metadata.create_all(bind=engine)

app = FastAPI(title="MindVault — Personal Knowledge & AI Workspace", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

STATIC_DIR = Path(__file__).resolve().parent.parent / "static"
STATIC_DIR.mkdir(exist_ok=True)
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


# ── Schemas ──────────────────────────────────────────────────────────────────

class RegisterRequest(BaseModel):
    username: str = Field(..., min_length=2, max_length=100)
    email: str = Field(..., min_length=3, max_length=255)
    password: str = Field(..., min_length=4, max_length=128)


class LoginRequest(BaseModel):
    username: str
    password: str


class TaskCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=255)
    description: str = ""
    priority: str = "MEDIUM"
    status: str = "TODO"
    due_date: Optional[str] = None


class TaskUpdate(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    priority: Optional[str] = None
    status: Optional[str] = None
    due_date: Optional[str] = None


class NoteCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=255)
    content: str = ""


class NoteUpdate(BaseModel):
    title: Optional[str] = None
    content: Optional[str] = None


class NoteAIRequest(BaseModel):
    action: str = "summarize"


class ChatRequest(BaseModel):
    message: str = Field(..., min_length=1)


# ── Root & Health ────────────────────────────────────────────────────────────

@app.get("/")
def serve_index():
    index_path = STATIC_DIR / "index.html"
    if not index_path.exists():
        return {"message": "MindVault API is running. Place frontend in /static/index.html."}
    return FileResponse(str(index_path))


@app.get("/favicon.ico", include_in_schema=False)
def serve_favicon():
    favicon_path = STATIC_DIR / "favicon.svg"
    if not favicon_path.exists():
        raise HTTPException(status_code=404, detail="Favicon not found")
    return FileResponse(str(favicon_path), media_type="image/svg+xml")


@app.get("/api/health")
def health_check():
    return {
        "status": "ok",
        "app": "MindVault",
        "ai_configured": is_ai_configured(),
    }


# ── Auth Routes ──────────────────────────────────────────────────────────────

@app.post("/api/auth/register")
def register(payload: RegisterRequest, db: Session = Depends(get_db)):
    if db.query(User).filter((User.username == payload.username) | (User.email == payload.email)).first():
        raise HTTPException(status_code=400, detail="Username or email already exists")

    user = User(
        username=payload.username,
        email=payload.email,
        hashed_password=hash_password(payload.password),
    )
    db.add(user)
    db.commit()
    db.refresh(user)

    token = create_access_token({"sub": str(user.id)})
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": {"id": user.id, "username": user.username, "email": user.email},
    }


@app.post("/api/auth/login")
def login(payload: LoginRequest, db: Session = Depends(get_db)):
    user = db.query(User).filter(User.username == payload.username).first()
    if not user or not verify_password(payload.password, user.hashed_password):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid username or password")

    token = create_access_token({"sub": str(user.id)})
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": {"id": user.id, "username": user.username, "email": user.email},
    }


@app.get("/api/auth/me")
def me(current_user: User = Depends(get_current_user)):
    return {"id": current_user.id, "username": current_user.username, "email": current_user.email}


# ── Task Routes ──────────────────────────────────────────────────────────────

@app.get("/api/tasks")
def list_tasks(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    tasks = db.query(Task).filter(Task.user_id == current_user.id).order_by(Task.created_at.desc()).all()
    return [
        {
            "id": t.id,
            "title": t.title,
            "description": t.description,
            "priority": t.priority,
            "status": t.status,
            "due_date": t.due_date,
            "created_at": t.created_at.isoformat() if t.created_at else None,
        }
        for t in tasks
    ]


@app.post("/api/tasks", status_code=201)
def create_task(payload: TaskCreate, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    task = Task(
        user_id=current_user.id,
        title=payload.title,
        description=payload.description,
        priority=payload.priority.upper(),
        status=payload.status.upper(),
        due_date=payload.due_date,
    )
    db.add(task)
    db.commit()
    db.refresh(task)
    return {
        "id": task.id,
        "title": task.title,
        "description": task.description,
        "priority": task.priority,
        "status": task.status,
        "due_date": task.due_date,
    }


@app.put("/api/tasks/{task_id}")
def update_task(
    task_id: int,
    payload: TaskUpdate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    task = db.query(Task).filter(Task.id == task_id, Task.user_id == current_user.id).first()
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")

    if payload.title is not None:
        task.title = payload.title
    if payload.description is not None:
        task.description = payload.description
    if payload.priority is not None:
        task.priority = payload.priority.upper()
    if payload.status is not None:
        task.status = payload.status.upper()
    if payload.due_date is not None:
        task.due_date = payload.due_date

    db.commit()
    db.refresh(task)
    return {
        "id": task.id,
        "title": task.title,
        "description": task.description,
        "priority": task.priority,
        "status": task.status,
        "due_date": task.due_date,
    }


@app.delete("/api/tasks/{task_id}")
def delete_task(task_id: int, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    task = db.query(Task).filter(Task.id == task_id, Task.user_id == current_user.id).first()
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    db.delete(task)
    db.commit()
    return {"deleted": True}


# ── Note Routes ──────────────────────────────────────────────────────────────

@app.get("/api/notes")
def list_notes(
    q: Optional[str] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if q and q.strip():
        notes = semantic_search_notes(
            db,
            current_user.id,
            q.strip(),
            top_k=20,
            fallback_to_recent=False,
        )
    else:
        notes = db.query(Note).filter(Note.user_id == current_user.id).order_by(Note.updated_at.desc()).all()

    return [
        {
            "id": n.id,
            "title": n.title,
            "content": n.content,
            "updated_at": n.updated_at.isoformat() if n.updated_at else None,
        }
        for n in notes
    ]


@app.post("/api/notes", status_code=201)
def create_note(payload: NoteCreate, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    vec = generate_embedding(f"{payload.title}\n{payload.content}")
    note = Note(
        user_id=current_user.id,
        title=payload.title,
        content=payload.content,
        embedding_json=json.dumps(vec) if vec else None,
    )
    db.add(note)
    db.commit()
    db.refresh(note)
    return {"id": note.id, "title": note.title, "content": note.content}


@app.put("/api/notes/{note_id}")
def update_note(
    note_id: int,
    payload: NoteUpdate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    note = db.query(Note).filter(Note.id == note_id, Note.user_id == current_user.id).first()
    if not note:
        raise HTTPException(status_code=404, detail="Note not found")

    if payload.title is not None:
        note.title = payload.title
    if payload.content is not None:
        note.content = payload.content

    vec = generate_embedding(f"{note.title}\n{note.content}")
    if vec:
        note.embedding_json = json.dumps(vec)

    db.commit()
    db.refresh(note)
    return {"id": note.id, "title": note.title, "content": note.content}


@app.delete("/api/notes/{note_id}")
def delete_note(note_id: int, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    note = db.query(Note).filter(Note.id == note_id, Note.user_id == current_user.id).first()
    if not note:
        raise HTTPException(status_code=404, detail="Note not found")
    db.delete(note)
    db.commit()
    return {"deleted": True}


@app.post("/api/notes/{note_id}/ai")
def note_ai_action(
    note_id: int,
    payload: NoteAIRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    note = db.query(Note).filter(Note.id == note_id, Note.user_id == current_user.id).first()
    if not note:
        raise HTTPException(status_code=404, detail="Note not found")
    result = run_note_ai_action(note.title, note.content, payload.action)
    return {"result": result}


# ── AI Chat Routes ───────────────────────────────────────────────────────────

@app.get("/api/chat/history")
def chat_history(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    msgs = (
        db.query(ChatMessage)
        .filter(ChatMessage.user_id == current_user.id)
        .order_by(ChatMessage.created_at.asc())
        .limit(100)
        .all()
    )
    return [{"id": m.id, "role": m.role, "content": m.content} for m in msgs]


@app.delete("/api/chat/history")
def clear_chat_history(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    db.query(ChatMessage).filter(ChatMessage.user_id == current_user.id).delete()
    db.commit()
    return {"cleared": True}


@app.post("/api/chat/stream")
async def chat_stream(
    payload: ChatRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    # Save user message
    user_msg = ChatMessage(user_id=current_user.id, role="user", content=payload.message)
    db.add(user_msg)
    db.commit()

    # Check for agentic task creation
    created_task_info = None
    task_data = maybe_extract_task_action(payload.message)
    if task_data:
        new_task = Task(
            user_id=current_user.id,
            title=task_data["title"],
            priority=task_data["priority"],
            due_date=task_data["due_date"],
            status="TODO",
        )
        db.add(new_task)
        db.commit()
        db.refresh(new_task)
        created_task_info = f"✅ Created task: **{new_task.title}** (Priority: {new_task.priority})\n\n"

    history_rows = (
        db.query(ChatMessage)
        .filter(ChatMessage.user_id == current_user.id)
        .order_by(ChatMessage.created_at.asc())
        .all()
    )
    history = [{"role": m.role, "content": m.content} for m in history_rows[:-1]]

    async def event_generator():
        full_reply = ""
        if created_task_info:
            full_reply += created_task_info
            yield f"data: {json.dumps({'chunk': created_task_info})}\n\n"

        async for chunk in stream_chat_response(db, current_user.id, current_user.username, payload.message, history):
            full_reply += chunk
            yield f"data: {json.dumps({'chunk': chunk})}\n\n"

        assistant_msg = ChatMessage(user_id=current_user.id, role="assistant", content=full_reply)
        db.add(assistant_msg)
        db.commit()
        yield f"data: {json.dumps({'done': True})}\n\n"

    return StreamingResponse(event_generator(), media_type="text/event-stream")
