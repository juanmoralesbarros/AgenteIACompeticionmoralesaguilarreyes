# main.py
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
# Si usas TrustedHostMiddleware, descomenta:
# from starlette.middleware.trustedhost import TrustedHostMiddleware

from dotenv import load_dotenv
load_dotenv()

# === Routers ===
from app.rutas.busqueda_usuario import router as usuarios_router
from app.rutas.info_usuario import router as info_router
from app.rutas.analisis_instagram import router as analisis_instagram_router
from app.rutas.obtencion_kpis import router as hojas_estado
from app.rutas.dossier import router as dossier_router
from app.rutas.judicial_controller import router as judicial_router
from app.rutas.sri_controller import router as sri_router
from app.rutas.ws_server import router as ws_router  # <- WebSocket

app = FastAPI(title="AgenteIA Backend")

# === CORS (desarrollo) ===
DEV_ORIGINS = [
    "http://localhost:3000", "http://127.0.0.1:3000",
    "http://localhost:5173", "http://127.0.0.1:5173",
    "http://localhost:8080", "http://127.0.0.1:8080",
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=DEV_ORIGINS,          # en dev, opcionalmente usa allow_origin_regex=".*"
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Si usas TrustedHostMiddleware o tienes 403 por host en dev, habilita:
# app.add_middleware(
#     TrustedHostMiddleware,
#     allowed_hosts=["localhost", "127.0.0.1", "[::1]", "*"]  # '*' solo para dev
# )

# === Health / raíz ===
@app.get("/health")
def health():
    return {"status": "ok"}

@app.get("/")
def root():
    return {"name": "AgenteIA Backend", "version": "v1"}

# === Rutas API v1 ===
app.include_router(usuarios_router,          prefix="/api/v1")
app.include_router(info_router,              prefix="/api/v1")
app.include_router(analisis_instagram_router, prefix="/api/v1")
app.include_router(hojas_estado,          prefix="/api/v1")
app.include_router(dossier_router,           prefix="/api/v1")
app.include_router(judicial_router,          prefix="/api/v1")
app.include_router(sri_router,               prefix="/api/v1")
app.include_router(ws_router,                prefix="/api/v1")  # <- WS: /api/v1/ws

# Ejecuta con:
# uvicorn main:app --reload
