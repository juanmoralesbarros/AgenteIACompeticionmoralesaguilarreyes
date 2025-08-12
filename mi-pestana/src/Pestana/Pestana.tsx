import React, { useState, useRef, useEffect, useMemo } from "react";
import "./Pestana.css";
import Panel from "./Panel";
import Chat from "./Chat";
import type { KpisFromIg, WSComment } from "../services/utilesPanel.mock";
// ⬇️ servicios (dejamos saveLastKpis para compat con flujo antiguo)
import {
  // uploadBalancePdf,  // ❌ ya no se usa aquí
  saveLastKpis,
  type ExtractedBalanceResponse,
  // Si tienes exportado el tipo BalanceKpis desde aquí, puedes reusarlo.
  // Si no, definimos uno local abajo.
} from "../services/utilesPanel";
import type { IgKpisPayload } from "../services/utilesPanel.mock";


// ---------------- Tipos ----------------
type AnalisisHojasResponse = {
  valores_por_hoja: Array<{
    anio: number | null;
    tipo: "balance" | "eri" | "efe";
    campo: string;
    valor: number | null;
    doc_hash: string;
  }>;
  pis_por_anio: Array<{
    anio: number | null;
    pi: string;            // ej: "liquidez_corriente", "roa", etc.
    valor: number | null;  // ratio
  }>;
  detalles: Record<string, any>;
};

// Si no lo tienes exportado, define un tipo local compatible con KpiGroups:
export type BalanceKpis = Record<string, { ratio: number | null; score?: number | null }>;

// ---------------- Componente ----------------
const Pestana: React.FC = () => {
  // --- Uploader ---
  const [showUploader, setShowUploader] = useState(false);
  const [droppedFiles, setDroppedFiles] = useState<File[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const API_BASE = "http://localhost:8000"
  // --- Estados flujo antiguo (un balance -> KPIs directos) ---
  const [lastKpis, setLastKpis] = useState<ExtractedBalanceResponse | null>(null);

  // --- Estados nuevo análisis multi-PDF ---
  const [analyzeData, setAnalyzeData] = useState<AnalisisHojasResponse | null>(null);

  // --- Proceso / errores ---
  const [processing, setProcessing] = useState(false);
  const [processError, setProcessError] = useState<string | null>(null);
  // ⬆️ junto a otros imports y tipos


  // --- Control modal ---
  const openUploader = () => setShowUploader(true);
  const closeUploader = () => {
    setShowUploader(false);
    setDroppedFiles([]);
    setProcessError(null);
    setProcessing(false);
  };
  const [igKpisMap, setIgKpisMap] = useState<KpisFromIg | null>(null);  // ⬅️ NUEVO
const [igKpisList, setIgKpisList] = useState<Array<{ key: string; label: string; ratio: number; score: number }>>([]); // ⬅️ NUEVO
const [igComments, setIgComments] = useState<WSComment[]>([]); // ⬅️ NUEVO
  useEffect(() => {
  try {
    const rawMap = localStorage.getItem("ig_kpis_map");
    const rawList = localStorage.getItem("ig_kpis_list");
    const rawComments = localStorage.getItem("ig_comments");
    if (rawMap) setIgKpisMap(JSON.parse(rawMap));
    if (rawList) setIgKpisList(JSON.parse(rawList));
    if (rawComments) setIgComments(JSON.parse(rawComments));
  } catch {}
}, []);
  const handleIgKpisReady = (payload: {
  kpisMap: KpisFromIg;
  kpisList: Array<{ key: string; label: string; ratio: number; score: number }>;
  comments: WSComment[];
}) => {
  setIgKpisMap(payload.kpisMap);
  setIgKpisList(payload.kpisList);
  setIgComments(payload.comments);

  localStorage.setItem("ig_kpis_map", JSON.stringify(payload.kpisMap));
  localStorage.setItem("ig_kpis_list", JSON.stringify(payload.kpisList));
  localStorage.setItem("ig_comments", JSON.stringify(payload.comments));
};


// handler que recibirá lo que envía el Panel
const handleIgKpisFromPanel = (payload: IgKpisPayload) => {
  setIgKpisMap(payload.kpisMap);
  setIgKpisList(payload.kpisList);
  setIgComments(payload.comments);

  // persistencia
  localStorage.setItem("ig_kpis_map", JSON.stringify(payload.kpisMap));
  localStorage.setItem("ig_kpis_list", JSON.stringify(payload.kpisList));
  localStorage.setItem("ig_comments", JSON.stringify(payload.comments));
};


  // -------- Drag & Drop --------
  const handleDragOver: React.DragEventHandler<HTMLDivElement> = (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  };
  const handleDrop: React.DragEventHandler<HTMLDivElement> = (e) => {
    e.preventDefault();
    const files = Array.from(e.dataTransfer.files || []);
    if (files.length) setDroppedFiles(files);
  };
  const handleBrowse = () => fileInputRef.current?.click();
  const handleChooseFiles: React.ChangeEventHandler<HTMLInputElement> = (e) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    if (files.length) setDroppedFiles(files);
  };

  // -------- type guard (legacy KPIs) --------
  const isExtractedBalanceResponse = (x: any): x is ExtractedBalanceResponse => {
    return (
      x &&
      typeof x === "object" &&
      typeof x.doc_hash === "string" &&
      typeof x.extraction_model === "string" &&
      x.fields &&
      typeof x.fields === "object" &&
      x.kpis &&
      typeof x.kpis === "object"
    );
  };

  // -------- Rehidratar análisis multi-PDF al montar --------
  useEffect(() => {
    try {
      const raw = localStorage.getItem("lastAnalyze");
      if (raw) {
        const parsed: AnalisisHojasResponse = JSON.parse(raw);
        if (parsed && parsed.valores_por_hoja && parsed.pis_por_anio) {
          setAnalyzeData(parsed);
          console.info("[Pestana] Análisis restaurado desde localStorage");
        }
      }
    } catch (err) {
      console.error("[Pestana] Error leyendo lastAnalyze:", err);
    }
  }, []);

  // -------- Procesar PDFs (múltiples) --------
  const handleProcess = async () => {
    if (!droppedFiles.length || processing) return;

    const pdfs = droppedFiles.filter(
      (f) => f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf")
    );

    if (!pdfs.length) {
      setProcessError("Selecciona al menos un archivo PDF.");
      return;
    }
    if (pdfs.some((f) => f.size === 0)) {
      setProcessError("Alguno de los archivos está vacío.");
      return;
    }

    console.groupCollapsed("[Uploader] Procesar PDFs");
    console.info("Archivos:", pdfs.map((p) => ({ name: p.name, size: p.size, type: p.type })));

    try {
      setProcessing(true);
      setProcessError(null);

      const fd = new FormData();
      pdfs.forEach((f) => fd.append("files", f, f.name));

      console.time("[Uploader] POST /hojas-estado/analyze");
      const res = await fetch(`${API_BASE}/api/v1/hojas-estado/analyze`, {
      method: "POST",
      body: fd,
      });
      console.timeEnd("[Uploader] POST /hojas-estado/analyze");

      if (!res.ok) throw new Error(`Error ${res.status}: no se pudo analizar los PDFs`);
      const data: AnalisisHojasResponse = await res.json();
      console.debug("Respuesta backend (analyze):", data);

      // 🧠 Guardar en memoria
      setAnalyzeData(data);

      // 💾 Persistir
      localStorage.setItem("lastAnalyze", JSON.stringify(data));

      closeUploader();
      console.info(`[Analyze] filas valores: ${data.valores_por_hoja.length}, pis: ${data.pis_por_anio.length}`);
    } catch (err: any) {
      console.error("Error procesando PDFs:", err);
      const msg = err?.message || (typeof err === "string" ? err : "Error procesando PDFs");
      setProcessError(msg);
    } finally {
      setProcessing(false);
      console.groupEnd();
    }
  };

  // -------- Callback de Panel (flujo antiguo) --------
  const handleKpisReadyFromChild = (data: ExtractedBalanceResponse) => {
    setLastKpis(data);
    saveLastKpis(data);
  };

  // ============================================================
  //          ADAPTERS para el Chat y el componente de pis
  // ============================================================

  // Año más reciente con pis disponibles
  const latestYear = useMemo(() => {
    if (!analyzeData || !analyzeData.pis_por_anio?.length) return null;
    const years = analyzeData.pis_por_anio
      .map((r) => r.anio)
      .filter((y): y is number => typeof y === "number");
    return years.length ? Math.max(...years) : null;
  }, [analyzeData]);

  // Catálogo ligero para el chat: { anio, name } por cada pi existente
  // (El chat puede decidir cuáles activar y mandarnos flags por WS)
  const pisCatalog: Array<{ anio: number | null; name: string }> = useMemo(() => {
    if (!analyzeData) return [];
    return analyzeData.pis_por_anio.map((r) => ({ anio: r.anio ?? null, name: r.pi }));
  }, [analyzeData]);

  // Mapa de valores por (año -> pi -> valor)
  const pisByYear: Record<string, Record<string, number | null>> = useMemo(() => {
    if (!analyzeData) return {};
    const idx: Record<string, Record<string, number | null>> = {};
    for (const r of analyzeData.pis_por_anio) {
      const key = String(r.anio ?? "N/A");
      idx[key] ??= {};
      idx[key][r.pi] = r.valor ?? null;
    }
    return idx;
  }, [analyzeData]);

  // Objeto que espera KpiGroups (modo kpis): { [piName]: { ratio, score? } }
  // — Por defecto usamos el año más reciente.
  const kpisFromAnalyze: BalanceKpis = useMemo(() => {
    if (!analyzeData || latestYear == null) return {};
    const key = String(latestYear);
    const row = pisByYear[key] || {};
    const out: BalanceKpis = {};
    for (const [piName, val] of Object.entries(row)) {
      out[piName] = { ratio: val ?? null, score: null };
    }
    return out;
  }, [analyzeData, latestYear, pisByYear]);

  // Flags booleanos por pi (true si hay valor numérico en el año seleccionado)
  const pisActiveFlags: Record<string, boolean> = useMemo(() => {
    const flags: Record<string, boolean> = {};
    for (const [name, v] of Object.entries(kpisFromAnalyze)) {
      flags[name] = v.ratio != null && Number.isFinite(v.ratio as number);
    }
    return flags;
  }, [kpisFromAnalyze]);

  // (Opcional) mapa de etiquetas para UI bonita
  const labelMap: Record<string, string> = {
    liquidez_corriente: "liquidez corriente",
    prueba_acida: "prueba ácida",
    endeudamiento: "endeudamiento",
    solvencia: "solvencia",
    apalancamiento: "apalancamiento",
    capital_trabajo: "capital de trabajo",
    margen_neto: "margen neto",
    roa: "ROA",
    roe: "ROE",
    calidad_utilidades_cfo_sobre_utilidad: "calidad de utilidades (CFO/Utilidad)",
  };

  return (
    <div className="main-container">
      <div className="grid-root">
        {/* 1fr : 2fr (panel : chat) */}
        <section className="card card-panel tone-panel">
        <Panel
          onOpenUploader={openUploader}
          onKpisReady={handleKpisReadyFromChild}   // legacy PDF (si lo usas)
          onIgKpisReady={handleIgKpisFromPanel}    // ⬅️ NUEVO
        />

        </section>

        <section className="card card-chat tone-chat">
          {/* Chat recibe:
              - kpis (legacy) si sigues usando ese flujo
              - analyzeData raw por si necesita tablas
              - kpisFromAnalyze para el componente de pis (KpiGroups)
              - pisCatalog (lista {anio, name}) para activar por WS
              - pisActiveFlags como estado inicial (activados si hay valor) */}
              <Chat
                kpis={lastKpis}
                analisis={analyzeData}
                kpisFromAnalyze={kpisFromAnalyze}
                pisCatalog={pisCatalog}
                pisActiveFlags={pisActiveFlags}
                latestYear={latestYear}
                labelMap={labelMap}
                kpisFromIG={igKpisMap || undefined}
                igKpisList={igKpisList}
                igComments={igComments}
              />

        </section>
      </div>

      {/* ---------- Modal Uploader ---------- */}
      {showUploader && (
        <div className="uploader-overlay" onClick={closeUploader}>
          <div
            className="uploader-modal"
            onClick={(e) => e.stopPropagation()}
            onDragOver={handleDragOver}
            onDrop={handleDrop}
          >
            <header className="uploader-head">
              <h3>Sube tus hojas financieras (PDF)</h3>
              <button className="uploader-close" onClick={closeUploader}>✕</button>
            </header>

            <div className="dropzone">
              <div className="dropzone-guide">
                <strong>Arrastra aquí</strong> tus <strong>PDFs de hojas financieras</strong>
                <div style={{ fontSize: ".9rem", marginTop: ".35rem", lineHeight: 1.35 }}>
                  Tipos admitidos:
                  <ul style={{ margin: ".35rem 0 0 1rem" }}>
                    <li><code>balance</code> — Estado de Situación Financiera / Balance General</li>
                    <li><code>eri</code> — Estado de Resultado Integral</li>
                    <li><code>efe</code> — Estado de Flujo de Efectivo</li>
                  </ul>
                </div>
                <span className="dropzone-sub">o</span>
                <button className="browse-btn" onClick={handleBrowse} type="button">
                  Buscar archivos
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf"
                  multiple
                  hidden
                  onChange={handleChooseFiles}
                />
              </div>
            </div>

            {droppedFiles.length > 0 && (
              <div className="files-list">
                <p className="files-title">Archivos listos:</p>
                <ul>
                  {droppedFiles.map((f, i) => (
                    <li key={i}>
                      <span className="file-name">{f.name}</span>
                      <span className="file-size">{(f.size / 1024).toFixed(1)} KB</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {processError && (
              <div className="uploader-error" role="alert" style={{ color: "var(--red-600)", marginTop: ".5rem" }}>
                {processError}
              </div>
            )}

            <footer className="uploader-foot">
              <button className="btn-secondary" onClick={closeUploader} disabled={processing}>
                Cancelar
              </button>
              <button
                className="btn-primary"
                type="button"
                onClick={handleProcess}
                disabled={droppedFiles.length === 0 || processing}
              >
                {processing ? "Procesando…" : "Procesar"}
              </button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
};

export default Pestana;
