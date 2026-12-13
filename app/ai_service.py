import json
import os
import re
from typing import AsyncGenerator
import numpy as np
from dotenv import load_dotenv
from google import genai
from sqlalchemy.orm import Session
from .models import Note, Task

load_dotenv()

GEMINI_MODEL = "gemini-2.5-flash-lite"
EMBEDDING_MODEL = "text-embedding-004"


def _get_client() -> genai.Client | None:
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key or api_key == "your_gemini_api_key_here":
        return None
    return genai.Client(api_key=api_key)


def is_ai_configured() -> bool:
    """Return True when a Gemini API key is configured."""
    return _get_client() is not None


def generate_embedding(text: str) -> list[float] | None:
    """Generate a vector embedding for the given text using Gemini."""
    client = _get_client()
    if not client or not text.strip():
        return None
    try:
        res = client.models.embed_content(model=EMBEDDING_MODEL, contents=text[:8000])
        return list(res.embeddings[0].values)
    except Exception:
        return None


def cosine_similarity(a: list[float], b: list[float]) -> float:
    va = np.array(a, dtype=np.float32)
    vb = np.array(b, dtype=np.float32)
    denom = np.linalg.norm(va) * np.linalg.norm(vb)
    if denom == 0:
        return 0.0
    return float(np.dot(va, vb) / denom)


def semantic_search_notes(
    db: Session,
    user_id: int,
    query: str,
    top_k: int = 5,
    fallback_to_recent: bool = True,
) -> list[Note]:
    """Search user notes by embedding similarity, falling back to keyword match."""
    notes = (
        db.query(Note)
        .filter(Note.user_id == user_id)
        .order_by(Note.updated_at.desc())
        .all()
    )
    if not notes:
        return []

    query_vec = generate_embedding(query)
    if query_vec is not None:
        scored: list[tuple[float, Note]] = []
        for note in notes:
            if note.embedding_json:
                try:
                    vec = json.loads(note.embedding_json)
                    score = cosine_similarity(query_vec, vec)
                    scored.append((score, note))
                except Exception:
                    pass
        if scored:
            scored.sort(key=lambda x: x[0], reverse=True)
            return [n for _, n in scored[:top_k]]

    # Keyword fallback if embeddings aren't available
    q = query.lower()
    matched = [
        n
        for n in notes
        if q in (n.title or "").lower() or q in (n.content or "").lower()
    ]
    if matched:
        return matched[:top_k]
    return notes[:top_k] if fallback_to_recent else []


def build_rag_context(db: Session, user_id: int, query: str) -> str:
    """Assemble relevant tasks and notes into a structured RAG context block."""
    tasks = db.query(Task).filter(Task.user_id == user_id).order_by(Task.created_at.desc()).limit(25).all()
    relevant_notes = semantic_search_notes(db, user_id, query, top_k=5, fallback_to_recent=True)

    lines = ["=== USER TASKS ==="]
    if not tasks:
        lines.append("No tasks yet.")
    else:
        for t in tasks:
            due = f" | Due: {t.due_date}" if t.due_date else ""
            lines.append(f"- [{t.status}] ({t.priority}) {t.title}{due}")

    lines.append("\n=== RELEVANT NOTES ===")
    if not relevant_notes:
        lines.append("No notes yet.")
    else:
        for n in relevant_notes:
            snippet = (n.content or "")[:600].replace("\n", " ")
            lines.append(f"- {n.title}: {snippet}")

    return "\n".join(lines)


def maybe_extract_task_action(query: str) -> dict | None:
    """Detect simple 'create task' intent and extract title/priority/due_date."""
    q_lower = query.lower().strip()
    triggers = ("create a task", "add a task", "create task", "add task", "remind me to")
    if not any(t in q_lower for t in triggers):
        return None

    client = _get_client()
    if not client:
        # Simple regex fallback for offline local mode
        cleaned = re.sub(
            r"^(create|add)\s+(a\s+)?task\s*(to\s*)?|^remind\s+me\s+to\s+",
            "",
            query,
            flags=re.IGNORECASE,
        ).strip()
        return {"title": (cleaned or query)[:255], "priority": "MEDIUM", "due_date": None}

    prompt = (
        "Extract task details from this user request as strict JSON with keys: "
        'title (string), priority ("LOW"|"MEDIUM"|"HIGH"), due_date (YYYY-MM-DD or null). '
        f"Request: {query}"
    )
    try:
        res = client.models.generate_content(model=GEMINI_MODEL, contents=prompt)
        raw = res.text.strip()
        raw = re.sub(r"^```json\s*|\s*```$", "", raw, flags=re.IGNORECASE).strip()
        data = json.loads(raw)
        if isinstance(data, dict) and data.get("title"):
            return {
                "title": str(data["title"])[:255],
                "priority": data.get("priority", "MEDIUM") if data.get("priority") in {"LOW", "MEDIUM", "HIGH"} else "MEDIUM",
                "due_date": data.get("due_date"),
            }
    except Exception:
        pass
    return None


async def stream_chat_response(
    db: Session,
    user_id: int,
    username: str,
    user_message: str,
    history: list[dict],
) -> AsyncGenerator[str, None]:
    """Stream AI response chunks using Gemini 2.5 Flash Lite with RAG context."""
    client = _get_client()
    if not client:
        yield (
            "⚠️ MindVault is running in **Local Mode** (`GEMINI_API_KEY` is not configured).\n\n"
            "Offline features — Tasks, Notes, keyword note search, and regex task creation "
            "(e.g. \"create a task to ...\") — remain fully active. "
            "To enable Gemini AI responses, semantic search, and note AI actions, "
            "add your `GEMINI_API_KEY` to `.env` and restart the server."
        )
        return

    rag_context = build_rag_context(db, user_id, user_message)
    system_prompt = (
        f"You are MindVault, {username}'s Personal Knowledge & AI Assistant. "
        "You have access to their real tasks and notes below. Be concise, helpful, and actionable.\n\n"
        f"{rag_context}"
    )

    # Format recent history
    history_text = "\n".join(
        f"{m['role'].upper()}: {m['content']}" for m in history[-8:]
    )
    full_prompt = f"{system_prompt}\n\n=== RECENT CHAT ===\n{history_text}\nUSER: {user_message}\nASSISTANT:"

    try:
        response = client.models.generate_content_stream(
            model=GEMINI_MODEL,
            contents=full_prompt,
        )
        for chunk in response:
            if chunk.text:
                yield chunk.text
    except Exception as exc:
        yield f"\n\n[AI Error: {exc}]"


def run_note_ai_action(note_title: str, note_content: str, action: str) -> str:
    """Run an AI helper action (summarize, explain, extract_actions, improve) on a note."""
    client = _get_client()
    if not client:
        return (
            "⚠️ GEMINI_API_KEY is not configured in .env. "
            "MindVault is running in Local Mode; add your key to enable Note AI actions."
        )

    instructions = {
        "summarize": "Summarize this note clearly in 3-5 bullet points.",
        "explain": "Explain the key concepts in this note in simple, clear terms.",
        "extract_actions": "Extract all actionable tasks or next steps as a bulleted checklist.",
        "improve": "Improve the clarity, grammar, and structure of this note while preserving its meaning.",
    }
    instruction = instructions.get(action, instructions["summarize"])
    prompt = f"{instruction}\n\nTitle: {note_title}\n\nContent:\n{note_content}"
    try:
        res = client.models.generate_content(model=GEMINI_MODEL, contents=prompt)
        return res.text.strip()
    except Exception as exc:
        return f"AI Error: {exc}"
