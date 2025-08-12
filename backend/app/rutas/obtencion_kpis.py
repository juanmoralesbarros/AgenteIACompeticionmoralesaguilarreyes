from fastapi import APIRouter, UploadFile, File, HTTPException
from pydantic import BaseModel, Field
from typing import Optional, Dict, Any, List, Tuple, NamedTuple, Literal
import os, re, json, hashlib
import fitz  # PyMuPDF
from langchain_chroma import Chroma
from langchain_openai import ChatOpenAI, OpenAIEmbeddings
from langchain.text_splitter import RecursiveCharacterTextSplitter
from langchain_core.prompts import ChatPromptTemplate
from langchain_core.output_parsers import JsonOutputParser

# ======================================================
# Configuración
# ======================================================
router = APIRouter(prefix="/hojas-estado", tags=["Estados financieros básicos"])

OPENAI_API_KEY = os.getenv("OPENAI_API_KEY")
if not OPENAI_API_KEY:
    raise RuntimeError("Falta OPENAI_API_KEY en backend/.env")

llm = ChatOpenAI(model="gpt-4o-mini", temperature=0)
embeddings = OpenAIEmbeddings(model="text-embedding-3-small")

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
CHROMA_DIR = os.path.join(BASE_DIR, "storage", "chroma")
os.makedirs(CHROMA_DIR, exist_ok=True)

COLLECTION_NAME = "basic_fin_chunks"

# ======================================================
# Utilidades base
# ======================================================
def pdf_hash(pdf_bytes: bytes) -> str:
    return hashlib.sha256(pdf_bytes).hexdigest()

def extract_pages_text(pdf_bytes: bytes) -> List[Tuple[int, str]]:
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    out: List[Tuple[int, str]] = []
    for i in range(doc.page_count):
        t = (doc.load_page(i).get_text("text") or "").strip()
        out.append((i + 1, t))
    return out

def split_pages(pages: List[Tuple[int, str]], chunk_size=1600, chunk_overlap=150):
    splitter = RecursiveCharacterTextSplitter(chunk_size=chunk_size, chunk_overlap=chunk_overlap)
    out: List[Tuple[str, Dict[str, Any]]] = []
    for pno, text in pages:
        if not text:
            continue
        for part in splitter.split_text(text):
            out.append((part, {"page": pno}))
    return out

def load_or_create_vs(texts, metadatas, collection_name: str) -> Chroma:
    try:
        vs = Chroma(collection_name=collection_name, embedding_function=embeddings, persist_directory=CHROMA_DIR)
        if vs._collection.count() > 0:
            return vs
    except Exception:
        pass
    return Chroma.from_texts(
        texts=texts,
        metadatas=metadatas,
        embedding=embeddings,
        collection_name=collection_name,
        persist_directory=CHROMA_DIR,
    )

def build_vectorstore(chunks: List[Tuple[str, Dict[str, Any]]]) -> Chroma:
    if not chunks:
        return Chroma.from_texts(
            texts=[""],
            metadatas=[{"doc_hash": "empty"}],
            embedding=embeddings,
            collection_name=f"{COLLECTION_NAME}_empty",
            persist_directory=CHROMA_DIR,
        )
    texts = [c[0] for c in chunks]
    metas = [c[1] for c in chunks]
    doc_hash = metas[0].get("doc_hash", "nohash")
    coll_name = f"{COLLECTION_NAME}_{doc_hash[:8]}"
    return load_or_create_vs(texts, metas, coll_name)

def sanitize_number_robust(x) -> Optional[float]:
    if x is None: return None
    if isinstance(x, (int, float)): return float(x)
    s = str(x).replace("\u2212","-").replace("–","-").replace("—","-")
    neg = False
    if "(" in s and ")" in s:
        neg = True
        s = s.replace("(", "").replace(")", "")
    s = s.strip().replace(" ", "").replace(".", "").replace(",", ".")
    m = re.search(r"-?\d+(\.\d+)?", s)
    if not m: return None
    val = float(m.group())
    return -abs(val) if neg and val >= 0 else val

HEADER_PATTERNS = {
    "ruc": r"\bRUC[:\s]*([0-9\-]+)",
    "empresa": r"(RAZ[ÓO]N SOCIAL|DENOMINACI[ÓO]N)[:\s]*([A-Z0-9\.\-&\s]+)",
    "anio": r"\b(20\d{2})\b",
    "escala": r"\b(en\s+mil(es)?|miles)\b",
}
def parse_header_meta(text: str) -> Dict[str, Any]:
    u = (text or "").upper()
    meta: Dict[str, Any] = {}
    if m := re.search(HEADER_PATTERNS["ruc"], u): meta["ruc"] = m.group(1).strip()
    if m := re.search(HEADER_PATTERNS["empresa"], u): meta["empresa"] = m.group(2).strip()
    if m := re.search(HEADER_PATTERNS["anio"], u): meta["anio"] = m.group(1).strip()
    if re.search(HEADER_PATTERNS["escala"], u): meta["escala"] = "miles"
    meta["scale_factor"] = 1000.0 if meta.get("escala") else 1.0
    return meta

def detect_year(filename: str, header_meta: Dict[str, Any], pages_text: List[Tuple[int, str]]) -> Optional[int]:
    if header_meta.get("anio"):
        try: return int(header_meta["anio"])
        except: pass
    m = re.search(r"(20\d{2})", filename)
    if m:
        try: return int(m.group(1))
        except: pass
    full = "\n".join(t for _, t in pages_text).upper()
    m2 = re.search(r"\b(20\d{2})\b", full)
    if m2:
        try: return int(m2.group(1))
        except: pass
    return None

def retrieve_context_generic(vs: Chroma, hints_map: Dict[str, List[str]], k: int = 5) -> Dict[str, Dict[str, Any]]:
    retriever = vs.as_retriever(search_kwargs={"k": k})
    out: Dict[str, Dict[str, Any]] = {}
    for f, hints in hints_map.items():
        query = " | ".join(hints)
        docs = retriever.invoke(query)
        pages = sorted(list({d.metadata.get("page") for d in docs if d and d.metadata.get("page")}))
        context = "\n\n".join([d.page_content for d in docs])
        out[f] = {"context": context, "pages": pages}
    return out

# ======================================================
# Detección de tipo de hoja
# ======================================================
BALANCE_MARKERS = ["ESTADO DE SITUACION FINANCIERA","ESTADO DE SITUACIÓN FINANCIERA","BALANCE GENERAL","1 ACTIVO","2 PASIVO","TOTAL ACTIVO","TOTAL PASIVO"]
ERI_MARKERS = ["ESTADO DE RESULTADO INTEGRAL","ESTADO DE RESULTADOS","VENTAS","COSTO DE VENTAS","UTILIDAD NETA","401","501","707"]
EFE_MARKERS = ["ESTADO DE FLUJO DE EFECTIVO","FLUJOS DE EFECTIVO","FLUJO DE EFECTIVO","ACTIVIDADES DE OPERACIÓN","9501","9505","9506","9507"]

def looks_like(full_text_upper: str, markers: List[str], min_hits: int = 1) -> Tuple[bool, int]:
    hits = sum(1 for m in markers if m in full_text_upper)
    return (hits >= min_hits, hits)

# ======================================================
# Prompts / Parsers por tipo
# ======================================================
# ---- Balance
class BalanceFields(BaseModel):
    is_balance: bool
    balance_confidence: float = Field(..., ge=0, le=1)
    fields: Dict[str, Optional[float]]
    field_confidence: Dict[str, Optional[float]]

TARGET_FIELDS_BAL = [
    "activos_corrientes","activos_no_corrientes","activos_totales",
    "pasivos_corrientes","pasivos_no_corrientes","pasivos_totales","inventarios",
]
HINTS_BAL = {
    "activos_corrientes": ["ACTIVO CORRIENTE", "ACTIVOS CORRIENTES"],
    "activos_no_corrientes": ["ACTIVO NO CORRIENTE", "ACTIVOS NO CORRIENTES"],
    "activos_totales": ["1 ACTIVO", "TOTAL ACTIVO", "TOTAL ACTIVOS"],
    "pasivos_corrientes": ["PASIVO CORRIENTE", "PASIVOS CORRIENTES"],
    "pasivos_no_corrientes": ["PASIVO NO CORRIENTE", "PASIVOS NO CORRIENTES"],
    "pasivos_totales": ["2 PASIVO", "TOTAL PASIVO", "TOTAL PASIVOS"],
    "inventarios": ["INVENTARIO", "INVENTARIOS", "EXISTENCIAS"],
}
parser_bal = JsonOutputParser(pydantic_object=BalanceFields)

SYSTEM_PROMPT_BAL = """Eres un analista contable.
1) Decide si es Balance (Estado de Situación Financiera).
2) Extrae: activos_corrientes, activos_no_corrientes, activos_totales, pasivos_corrientes, pasivos_no_corrientes, pasivos_totales, inventarios.
- Usa solo el contexto del campo.
- Si faltan totales, total = (corriente||0)+(no_corriente||0).
- Números 1234.56. Sin evidencia → null baja confianza.
Devuelve SOLO JSON estricto."""
USER_PROMPT_BAL = """[activos_corrientes]
{activos_corrientes}

[activos_no_corrientes]
{activos_no_corrientes}

[activos_totales]
{activos_totales}

[pasivos_corrientes]
{pasivos_corrientes}

[pasivos_no_corrientes]
{pasivos_no_corrientes}

[pasivos_totales]
{pasivos_totales}

[inventarios]
{inventarios}

{format_instructions}
"""
prompt_bal = ChatPromptTemplate.from_messages([("system", SYSTEM_PROMPT_BAL), ("human", USER_PROMPT_BAL)])

# ---- ERI
class ERIFields(BaseModel):
    is_eri: bool
    eri_confidence: float = Field(..., ge=0, le=1)
    fields: Dict[str, Optional[float]]
    field_confidence: Dict[str, Optional[float]]

TARGET_FIELDS_ERI = ["ventas","costo_ventas","utilidad_neta"]
HINTS_ERI = {
    "ventas": ["40101 VENTA DE BIENES", "INGRESOS DE ACTIVIDADES ORDINARIAS", "VENTAS", "401"],
    "costo_ventas": ["501 COSTO DE VENTAS", "COSTO DE VENTAS Y PRODUCCIÓN", "501"],
    "utilidad_neta": ["707 GANANCIA (PÉRDIDA) NETA DEL PERIODO", "UTILIDAD NETA", "RESULTADO NETO", "707"],
}
parser_eri = JsonOutputParser(pydantic_object=ERIFields)

SYSTEM_PROMPT_ERI = """Eres un analista contable.
1) Decide si es ERI.
2) Extrae: ventas, costo_ventas, utilidad_neta. Prioriza códigos 401.., 501.., 707..
- Números 1234.56. Sin evidencia → null baja confianza.
Devuelve SOLO JSON estricto."""
USER_PROMPT_ERI = """[ventas]
{ventas}

[costo_ventas]
{costo_ventas}

[utilidad_neta]
{utilidad_neta}

{format_instructions}
"""
prompt_eri = ChatPromptTemplate.from_messages([("system", SYSTEM_PROMPT_ERI), ("human", USER_PROMPT_ERI)])

# ---- EFE
class EFEFields(BaseModel):
    is_cashflow: bool
    cashflow_confidence: float = Field(..., ge=0, le=1)
    fields: Dict[str, Optional[float]]
    field_confidence: Dict[str, Optional[float]]

TARGET_FIELDS_EFE = ["flujo_operacion","neto_efectivo","efectivo_inicio","efectivo_final"]
HINTS_EFE = {
    "flujo_operacion": ["9501", "FLUJOS DE EFECTIVO", "ACTIVIDADES DE OPERACIÓN"],
    "neto_efectivo": ["9505", "INCREMENTO (DISMINUCIÓN) NETO DE EFECTIVO"],
    "efectivo_inicio": ["9506", "EFECTIVO ... PRINCIPIO DEL PERIODO"],
    "efectivo_final": ["9507", "EFECTIVO ... FINAL DEL PERIODO"],
}
parser_efe = JsonOutputParser(pydantic_object=EFEFields)

SYSTEM_PROMPT_EFE = """Eres un analista contable.
1) Decide si es EFE.
2) Extrae SOLO: 9501 (flujo_operacion), 9505 (neto_efectivo), 9506 (efectivo_inicio), 9507 (efectivo_final).
- Coincidencia exacta preferida; si falta, usa contexto.
- Números 1234.56. Sin evidencia → null baja confianza.
Devuelve SOLO JSON estricto."""
USER_PROMPT_EFE = """[flujo_operacion]
{flujo_operacion}

[neto_efectivo]
{neto_efectivo}

[efectivo_inicio]
{efectivo_inicio}

[efectivo_final]
{efectivo_final}

{format_instructions}
"""
prompt_efe = ChatPromptTemplate.from_messages([("system", SYSTEM_PROMPT_EFE), ("human", USER_PROMPT_EFE)])

# ======================================================
# Extractores
# ======================================================
def extract_balance(vs: Chroma, header_meta: Dict[str, Any]) -> Dict[str, Any]:
    ctx_map = retrieve_context_generic(vs, HINTS_BAL, k=5)
    chain = prompt_bal | llm | parser_bal
    res = chain.invoke({
        "activos_corrientes": ctx_map["activos_corrientes"]["context"],
        "activos_no_corrientes": ctx_map["activos_no_corrientes"]["context"],
        "activos_totales": ctx_map["activos_totales"]["context"],
        "pasivos_corrientes": ctx_map["pasivos_corrientes"]["context"],
        "pasivos_no_corrientes": ctx_map["pasivos_no_corrientes"]["context"],
        "pasivos_totales": ctx_map["pasivos_totales"]["context"],
        "inventarios": ctx_map["inventarios"]["context"],
        "format_instructions": parser_bal.get_format_instructions(),
    })
    f = res.get("fields") or {}
    fc = res.get("field_confidence") or {}
    ac  = sanitize_number_robust(f.get("activos_corrientes"))
    anc = sanitize_number_robust(f.get("activos_no_corrientes"))
    at  = sanitize_number_robust(f.get("activos_totales"))
    pc  = sanitize_number_robust(f.get("pasivos_corrientes"))
    pnc = sanitize_number_robust(f.get("pasivos_no_corrientes"))
    pt  = sanitize_number_robust(f.get("pasivos_totales"))
    inv = sanitize_number_robust(f.get("inventarios"))
    if at is None and (ac is not None or anc is not None):
        at = (ac or 0.0) + (anc or 0.0); fc["activos_totales"] = min((fc.get("activos_corrientes") or 0.6),(fc.get("activos_no_corrientes") or 0.6))
    if pt is None and (pc is not None or pnc is not None):
        pt = (pc or 0.0) + (pnc or 0.0); fc["pasivos_totales"] = min((fc.get("pasivos_corrientes") or 0.6),(fc.get("pasivos_no_corrientes") or 0.6))
    scale = float(header_meta.get("scale_factor", 1.0) or 1.0)
    def sc(x): return None if x is None else float(x)*scale
    return {
        "fields": {
            "activos_corrientes": sc(ac),
            "activos_no_corrientes": sc(anc),
            "activos_totales": sc(at),
            "pasivos_corrientes": sc(pc),
            "pasivos_no_corrientes": sc(pnc),
            "pasivos_totales": sc(pt),
            "inventarios": sc(inv),
        },
        "field_confidence": {k: (None if fc.get(k) is None else float(fc.get(k))) for k in TARGET_FIELDS_BAL},
        "is_balance": bool(res.get("is_balance")),
        "confidence": float(res.get("balance_confidence") or 0.0),
    }

def extract_eri(vs: Chroma, header_meta: Dict[str, Any]) -> Dict[str, Any]:
    ctx_map = retrieve_context_generic(vs, HINTS_ERI, k=5)
    chain = prompt_eri | llm | parser_eri
    res = chain.invoke({
        "ventas": ctx_map["ventas"]["context"],
        "costo_ventas": ctx_map["costo_ventas"]["context"],
        "utilidad_neta": ctx_map["utilidad_neta"]["context"],
        "format_instructions": parser_eri.get_format_instructions(),
    })
    scale = float(header_meta.get("scale_factor", 1.0) or 1.0)
    def sc(x): 
        v = sanitize_number_robust(x)
        return None if v is None else float(v)*scale
    return {
        "fields": {k: sc((res.get("fields") or {}).get(k)) for k in TARGET_FIELDS_ERI},
        "field_confidence": {k: (None if (res.get("field_confidence") or {}).get(k) is None else float((res.get("field_confidence") or {})[k])) for k in TARGET_FIELDS_ERI},
        "is_eri": bool(res.get("is_eri")),
        "confidence": float(res.get("eri_confidence") or 0.0),
    }

def extract_efe(pages: List[Tuple[int,str]], vs: Chroma, header_meta: Dict[str, Any]) -> Dict[str, Any]:
    code_pat = re.compile(r"(?P<code>\b9[5]\d{2,3}\b)[^\-+\d]{0,40}(?P<val>[\(\)\-\d\.\,]+)")
    last_by_code: Dict[str, float] = {}
    for pno, text in pages:
        for line in text.splitlines():
            m = code_pat.search(line)
            if not m: continue
            code = m.group("code")
            val = sanitize_number_robust(m.group("val"))
            if val is None: continue
            last_by_code[code] = val
    fields = {
        "flujo_operacion": last_by_code.get("9501"),
        "neto_efectivo": last_by_code.get("9505"),
        "efectivo_inicio": last_by_code.get("9506"),
        "efectivo_final": last_by_code.get("9507"),
    }
    missing = [k for k,v in fields.items() if v is None]
    if missing:
        ctx_map = retrieve_context_generic(vs, HINTS_EFE, k=5)
        chain = prompt_efe | llm | parser_efe
        res = chain.invoke({
            "flujo_operacion": ctx_map["flujo_operacion"]["context"],
            "neto_efectivo": ctx_map["neto_efectivo"]["context"],
            "efectivo_inicio": ctx_map["efectivo_inicio"]["context"],
            "efectivo_final": ctx_map["efectivo_final"]["context"],
            "format_instructions": parser_efe.get_format_instructions(),
        })
        for k in missing:
            v = sanitize_number_robust((res.get("fields") or {}).get(k))
            if v is not None: fields[k] = v
    scale = float(header_meta.get("scale_factor", 1.0) or 1.0)
    fields = {k: (None if v is None else float(v)*scale) for k,v in fields.items()}
    found = sum(1 for v in fields.values() if v is not None)
    return {
        "fields": fields,
        "field_confidence": {k: (0.95 if k in ["flujo_operacion","neto_efectivo","efectivo_inicio","efectivo_final"] and fields[k] is not None else None) for k in TARGET_FIELDS_EFE},
        "is_cashflow": found >= 2,
        "confidence": 0.25*found,
    }

# ======================================================
# pis (métricas)
# ======================================================
class PISVal(NamedTuple):
    ratio: Optional[float]
    score: Optional[float]  # algunas traen un score heurístico

def _safe_div(a, b):
    if a is None or b in (None, 0): return None
    return a / b

def _cap(x): return None if x is None else round(float(x), 6)

def pi_liquidez(ac, pc) -> PISVal:
    r = _safe_div(ac, pc); 
    if r is None: return PISVal(None, None)
    score = 10 if r < 1 else (50+(r-1)*(20/0.5) if r<=1.5 else 70+(r-1.5)*(25/1.5) if r<=3 else 90)
    return PISVal(_cap(r), round(score,1))

def pi_prueba_acida(ac, inv, pc) -> PISVal:
    if ac is None or pc in (None,0): return PISVal(None,None)
    r = _safe_div(ac-(inv or 0.0), pc)
    if r is None: return PISVal(None,None)
    score = 15 if r<0.6 else (40+(r-0.6)*(20/0.2) if r<=0.8 else 60+(r-0.8)*(25/0.4) if r<=1.2 else 90)
    return PISVal(_cap(r), round(score,1))

def pi_endeudamiento(pt, at) -> PISVal:
    r = _safe_div(pt, at); 
    if r is None: return PISVal(None, None)
    score = 10 if r>0.8 else (10+(0.8-r)*(20/0.2) if r>0.6 else 30+(0.6-r)*(30/0.2) if r>0.4 else 60+(0.4-r)*(25/0.2) if r>0.2 else 95)
    return PISVal(_cap(r), round(score,1))

def pi_solvencia(at, pt) -> PISVal:
    r = _safe_div(at, pt)
    if r is None: return PISVal(None,None)
    score = 10 if r<1 else (45+(r-1)*(20/0.5) if r<=1.5 else 65+(r-1.5)*(25/1.0) if r<=2.5 else 92)
    return PISVal(_cap(r), round(score,1))

def pi_apalancamiento(pt, at) -> PISVal:
    if pt is None or at in (None,0): return PISVal(None,None)
    pat = at-pt
    if pat in (None,0): return PISVal(None,None)
    r = _safe_div(pt, pat)
    if r is None: return PISVal(None,None)
    score = 10 if r>2 else (30+(2-r)*(30/1) if r>1 else 60+(1-r)*(25/0.5) if r>0.5 else 92)
    return PISVal(_cap(r), round(score,1))

def pi_capital_trabajo(ac, pc) -> PISVal:
    if ac is None or pc is None: return PISVal(None,None)
    r = ac-pc
    return PISVal(_cap(r), 90.0 if r>0 else 30.0)

def pi_margen_neto(utilidad_neta, ventas) -> Optional[float]:
    return _safe_div(utilidad_neta, ventas)

def pi_roa(utilidad_neta, activos_totales) -> Optional[float]:
    return _safe_div(utilidad_neta, activos_totales)

def pi_roe(utilidad_neta, patrimonio) -> Optional[float]:
    return _safe_div(utilidad_neta, patrimonio)

def pi_calidad_utilidades(cfo, utilidad_neta) -> Optional[float]:
    return _safe_div(cfo, utilidad_neta)

# ======================================================
# Modelos de salida (tablas)
# ======================================================
class ValoresPorHojaRow(BaseModel):
    anio: Optional[int]
    tipo: Literal["balance","eri","efe"]
    campo: str
    valor: Optional[float]
    doc_hash: str

class PISPorAnioRow(BaseModel):
    anio: Optional[int]
    pi: str
    valor: Optional[float]

class AnalisisHojasResponse(BaseModel):
    valores_por_hoja: List[ValoresPorHojaRow]
    pis_por_anio: List[PISPorAnioRow]
    detalles: Dict[str, Any]  # por si quieres depurar (per-doc)

# ======================================================
# Endpoint principal
# ======================================================
@router.post("/analyze", response_model=AnalisisHojasResponse)
async def analyze(files: List[UploadFile] = File(...)):
    if not files:
        raise HTTPException(status_code=400, detail="Sube al menos un PDF.")

    valores_tab: List[ValoresPorHojaRow] = []
    detalles_por_doc: Dict[str, Any] = {}
    # para construir pis por año
    por_anio: Dict[int, Dict[str, Dict[str, float]]] = {}  # anio -> tipo -> fields

    for f in files:
        if not f.filename.lower().endswith(".pdf"):
            raise HTTPException(status_code=400, detail=f"{f.filename} no es PDF.")
        pdf_bytes = await f.read()
        doc_id = pdf_hash(pdf_bytes)
        pages = extract_pages_text(pdf_bytes)
        if not pages:
            raise HTTPException(status_code=422, detail=f"No se extrajo texto de {f.filename} (¿escaneado sin OCR?).")
        header_meta = parse_header_meta(pages[0][1] if pages else "")
        anio = detect_year(f.filename, header_meta, pages)

        full_upper = "\n".join([t.upper() for _, t in pages])
        is_bal, _ = looks_like(full_upper, BALANCE_MARKERS, 1)
        is_eri, _ = looks_like(full_upper, ERI_MARKERS, 1)
        is_efe, _ = looks_like(full_upper, EFE_MARKERS, 1)

        chunks = split_pages(pages, 1600, 150)
        chunks = [(txt, {**meta, "doc_hash": doc_id}) for (txt, meta) in chunks]
        vs = build_vectorstore(chunks)

        if is_bal:
            det = extract_balance(vs, header_meta)
            detalles_por_doc[doc_id] = {"tipo": "balance", "anio": anio, **det}
            fields = det["fields"]
            for k, v in fields.items():
                valores_tab.append(ValoresPorHojaRow(anio=anio, tipo="balance", campo=k, valor=v, doc_hash=doc_id))
            if anio is not None:
                por_anio.setdefault(anio, {})["balance"] = {k: (None if v is None else float(v)) for k, v in fields.items()}

        elif is_eri:
            det = extract_eri(vs, header_meta)
            detalles_por_doc[doc_id] = {"tipo": "eri", "anio": anio, **det}
            fields = det["fields"]
            for k, v in fields.items():
                valores_tab.append(ValoresPorHojaRow(anio=anio, tipo="eri", campo=k, valor=v, doc_hash=doc_id))
            if anio is not None:
                por_anio.setdefault(anio, {})["eri"] = {k: (None if v is None else float(v)) for k, v in fields.items()}

        elif is_efe:
            det = extract_efe(pages, vs, header_meta)
            detalles_por_doc[doc_id] = {"tipo": "efe", "anio": anio, **det}
            fields = det["fields"]
            for k, v in fields.items():
                valores_tab.append(ValoresPorHojaRow(anio=anio, tipo="efe", campo=k, valor=v, doc_hash=doc_id))
            if anio is not None:
                por_anio.setdefault(anio, {})["efe"] = {k: (None if v is None else float(v)) for k, v in fields.items()}

        else:
            detalles_por_doc[doc_id] = {"tipo": "unknown", "anio": anio, "nota": "No se detectó tipo"}

    # ==================================================
    # Construcción de pis por año (flexible segun hojas)
    # ==================================================
    pis_tab: List[PISPorAnioRow] = []

    for anio, hojas in por_anio.items():
        bal = hojas.get("balance", {})
        eri = hojas.get("eri", {})
        efe = hojas.get("efe", {})

        # pis basados SOLO en Balance
        if bal:
            ac  = bal.get("activos_corrientes")
            anc = bal.get("activos_no_corrientes")
            at  = bal.get("activos_totales")
            pc  = bal.get("pasivos_corrientes")
            pnc = bal.get("pasivos_no_corrientes")
            pt  = bal.get("pasivos_totales")
            inv = bal.get("inventarios")

            pis_tab.append(PISPorAnioRow(anio=anio, pi="liquidez_corriente", valor=pi_liquidez(ac, pc).ratio))
            pis_tab.append(PISPorAnioRow(anio=anio, pi="prueba_acida", valor=pi_prueba_acida(ac, inv, pc).ratio))
            pis_tab.append(PISPorAnioRow(anio=anio, pi="endeudamiento", valor=pi_endeudamiento(pt, at).ratio))
            pis_tab.append(PISPorAnioRow(anio=anio, pi="solvencia", valor=pi_solvencia(at, pt).ratio))
            pis_tab.append(PISPorAnioRow(anio=anio, pi="apalancamiento", valor=pi_apalancamiento(pt, at).ratio))
            pis_tab.append(PISPorAnioRow(anio=anio, pi="capital_trabajo", valor=pi_capital_trabajo(ac, pc).ratio))

            # pis cruzados Balance + ERI
            if eri:
                ventas = eri.get("ventas")
                util_neta = eri.get("utilidad_neta")
                patrimonio = (None if (at is None or pt is None) else (at - pt))
                pis_tab.append(PISPorAnioRow(anio=anio, pi="margen_neto", valor=pi_margen_neto(util_neta, ventas)))
                pis_tab.append(PISPorAnioRow(anio=anio, pi="roa", valor=pi_roa(util_neta, at)))
                pis_tab.append(PISPorAnioRow(anio=anio, pi="roe", valor=pi_roe(util_neta, patrimonio)))

        # pis cruzados EFE + ERI (calidad de utilidades)
        if efe and eri:
            cfo = efe.get("flujo_operacion") or efe.get("neto_efectivo")
            util_neta = eri.get("utilidad_neta")
            pis_tab.append(PISPorAnioRow(anio=anio, pi="calidad_utilidades_cfo_sobre_utilidad", valor=pi_calidad_utilidades(cfo, util_neta)))

    return AnalisisHojasResponse(
        valores_por_hoja=valores_tab,
        pis_por_anio=pis_tab,
        detalles=detalles_por_doc
    )
