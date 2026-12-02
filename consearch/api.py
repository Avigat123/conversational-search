"""Optional HTTP API & Web UI server. Run with: uvicorn consearch.api:app --reload"""

from dataclasses import asdict
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .config import Settings
from .session import ConversationSession, new_session

STATIC_DIR = Path(__file__).resolve().parent / "static"

app = FastAPI(title="Conversational Search", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)
if STATIC_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

sessions: dict[str, ConversationSession] = {}  # in-memory; swap for Redis/DB in production


def _get_or_create_session(session_id: str) -> ConversationSession:
    if session_id not in sessions:
        sessions[session_id] = new_session()
    return sessions[session_id]


class SourceOut(BaseModel):
    id: int
    title: str
    url: str
    kind: str


class HistoryMessage(BaseModel):
    role: str
    content: str


class AskRequest(BaseModel):
    session_id: str
    question: str
    history: list[HistoryMessage] | None = None
    sources: list[SourceOut] | None = None


class RestoreRequest(BaseModel):
    history: list[HistoryMessage] = []
    sources: list[SourceOut] = []


class IngestRequest(BaseModel):
    filename: str
    content: str


class AskResponse(BaseModel):
    answer: str
    sources: list[SourceOut]
    steps: int
    trace: list[str]
    standalone_query: str = ""


@app.get("/", include_in_schema=False)
def index():
    index_path = STATIC_DIR / "index.html"
    if not index_path.exists():
        raise HTTPException(status_code=404, detail="Frontend assets not found.")
    return FileResponse(index_path)


@app.get("/api/config")
def get_config() -> dict:
    settings = Settings()
    is_local = "localhost" in settings.llm_base_url or "127.0.0.1" in settings.llm_base_url
    return {
        "model": settings.model,
        "search_provider": settings.search_provider,
        "embedder": settings.embedder,
        "max_agent_steps": settings.max_agent_steps,
        "configured": bool(settings.llm_api_key) or is_local,
    }


@app.post("/ask", response_model=AskResponse)
def ask(req: AskRequest) -> AskResponse:
    question = req.question.strip()
    if not question:
        raise HTTPException(status_code=400, detail="Question cannot be empty.")
    try:
        session = _get_or_create_session(req.session_id)
        if not session.history and req.history:
            session.restore(
                [m.model_dump() for m in req.history],
                [s.model_dump() for s in (req.sources or [])],
            )
        result = session.ask(question)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        msg = str(exc)
        status = 401 if "401" in msg or "Authentication" in msg else 502
        raise HTTPException(status_code=status, detail=msg) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Search failed: {exc}") from exc

    return AskResponse(
        answer=result.text,
        sources=[SourceOut(**asdict(s)) for s in result.sources],
        steps=result.steps,
        trace=result.trace,
        standalone_query=result.standalone_query,
    )


@app.post("/sessions/{session_id}/restore", response_model=list[SourceOut])
def restore_session(session_id: str, req: RestoreRequest) -> list[SourceOut]:
    session = _get_or_create_session(session_id)
    if not session.history and req.history:
        session.restore(
            [m.model_dump() for m in req.history],
            [s.model_dump() for s in req.sources],
        )
    return [SourceOut(**asdict(s)) for s in session.workspace.registry.all()]


@app.get("/sessions/{session_id}/sources", response_model=list[SourceOut])
def list_sources(session_id: str) -> list[SourceOut]:
    session = sessions.get(session_id)
    if not session:
        return []
    return [SourceOut(**asdict(s)) for s in session.workspace.registry.all()]


@app.post("/sessions/{session_id}/ingest", response_model=SourceOut)
def ingest_document(session_id: str, req: IngestRequest) -> SourceOut:
    filename = req.filename.strip()
    if not filename:
        raise HTTPException(status_code=400, detail="Filename is required.")
    if not req.content.strip():
        raise HTTPException(status_code=400, detail="Document content cannot be empty.")
    try:
        session = _get_or_create_session(session_id)
        src = session.ingest_text(filename, req.content)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return SourceOut(**asdict(src))


@app.delete("/sessions/{session_id}")
def reset(session_id: str) -> dict:
    sessions.pop(session_id, None)
    return {"status": "reset"}
