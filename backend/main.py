from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
import os
import logging
from dotenv import load_dotenv
load_dotenv()

# basicConfig is a no-op once uvicorn has configured the root logger,
# so we attach a dedicated handler to our own logger hierarchy.
_hestia_logger = logging.getLogger("hestia")
_hestia_logger.setLevel(logging.DEBUG)
if not _hestia_logger.handlers:
    _handler = logging.StreamHandler()
    _handler.setFormatter(
        logging.Formatter(
            "%(asctime)s [%(levelname)s] %(name)s: %(message)s",
            datefmt="%Y-%m-%d %H:%M:%S",
        )
    )
    _hestia_logger.addHandler(_handler)
_hestia_logger.propagate = False  # avoid double-printing via uvicorn root

logger = _hestia_logger

from database import engine, ensure_schema_upgrades
from models import Base

# Create all tables on startup, then apply in-place column additions.
Base.metadata.create_all(bind=engine)
ensure_schema_upgrades()

from database import SessionLocal
from models import User

# Legacy hardcoded family-member seed. Replaced by the invite-code flow.
# Set HESTIA_SEED_LEGACY_USERS=1 only for local dev against pre-auth fixtures.
def seed_users():
    if os.environ.get("HESTIA_SEED_LEGACY_USERS", "").lower() not in {"1", "true", "yes"}:
        return
    db = SessionLocal()
    try:
        users = [
            User(id="1", display_name="Mom"),
            User(id="2", display_name="Dad"),
            User(id="3", display_name="Kids"),
        ]
        for u in users:
            existing = db.query(User).filter(User.id == u.id).first()
            if not existing:
                db.add(u)
        db.commit()
    finally:
        db.close()

seed_users()

import contextlib

from mcp_server import fresh_session_manager, mcp_asgi_app


@contextlib.asynccontextmanager
async def lifespan(_app):
    # The MCP session manager owns a task group that must span the app's life.
    async with fresh_session_manager().run():
        yield


app = FastAPI(title="Hestia Engine", lifespan=lifespan)

# CORS setup — scope origins for credential support
allowed_origins = os.environ.get(
    "CORS_ORIGINS", "http://localhost:3000"
).split(",")
logger.info("CORS allowed origins: %s", allowed_origins)

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Determine upload directory (works in Docker and local dev)
UPLOAD_DIR = os.environ.get(
    "UPLOAD_DIR",
    os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "data", "uploads"))
)
os.makedirs(UPLOAD_DIR, exist_ok=True)
logger.info("Upload directory: %s", UPLOAD_DIR)

# Mount static files for images
app.mount("/images", StaticFiles(directory=UPLOAD_DIR), name="images")

from routers import recipes, auth, tags, plans, audit, drafts, pins
app.include_router(auth.router)
# Drafts first: its literal /recipes/drafts path must win over the recipes
# router's /recipes/{recipe_id} catch-all, and FastAPI matches in include order.
app.include_router(drafts.router)
app.include_router(recipes.router)
app.include_router(tags.router)
app.include_router(plans.router)
app.include_router(audit.router)
app.include_router(pins.router)

# MCP for agents (Muse etc.): API-token auth, see mcp_server.py. Registered as a
# plain route (not a Mount) so both /mcp and /mcp/ work without redirects.
from starlette.routing import Route
app.router.routes.append(Route("/mcp", endpoint=mcp_asgi_app, methods=["GET", "POST", "DELETE"]))
app.router.routes.append(Route("/mcp/", endpoint=mcp_asgi_app, methods=["GET", "POST", "DELETE"]))

@app.get("/")
def read_root():
    logger.debug("Health check endpoint called")
    return {"status": "ok", "message": "Hestia API is running"}


@app.get("/health")
def health():
    """Unauthenticated liveness probe for verify.ps1 and uptime checks."""
    return {"status": "ok"}
