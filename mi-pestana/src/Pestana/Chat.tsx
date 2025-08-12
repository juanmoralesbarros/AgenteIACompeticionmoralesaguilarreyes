import React, { useEffect, useRef, useState } from "react";
import "./Chat.css";
// arriba, junto a otros imports
import type { WSComment, KpisFromIg } from "../services/utilesPanel.mock";

import { ChatWebSocket, type ChatWsOptions } from "../services/utilesChat";
import { useKpiScoringV2 } from "../hooks/useKpiScoringDemo";
import Landing from "../Pestana/landing/Landing";
import LegalNomina from "./legal/LegalNomina";
import SRI from "./legal/SRI";
import ScoreSummary from "../Pestana/kpi/ScoreSummary";
import GatesPanel from "../Pestana/kpi/GatesPanel";
import KpiGroups from "../Pestana/kpi/KpiGroups";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faSpinner } from "@fortawesome/free-solid-svg-icons";
import type { ExtractedBalanceResponse } from "../services/utilesPanel";


// ==================== NUEVO: tipos adicionales para props opcionales ====================
export type BalanceKpis = Record<string, { ratio: number | null; score?: number | null }>;

export type AnalisisHojasResponse = {
  valores_por_hoja: Array<{ anio: number | null; tipo: "balance" | "eri" | "efe"; campo: string; valor: number | null; doc_hash: string }>;
  pis_por_anio: Array<{ anio: number | null; pi: string; valor: number | null }>;
  detalles: Record<string, any>;
};
// =========================================================================================


type ChatProps = {
  kpis?: ExtractedBalanceResponse | null;

  // ya existentes
  analisis?: AnalisisHojasResponse | null;
  kpisFromAnalyze?: BalanceKpis;
  pisCatalog?: Array<{ anio: number | null; name: string }>;
  pisActiveFlags?: Record<string, boolean>;
  latestYear?: number | null;
  labelMap?: Record<string, string>;

  // ⬇️ NUEVAS
  kpisFromIG?: KpisFromIg;  // mapa { reputacion_digital: {ratio, score}, ... }
  igComments?: WSComment[]; // comentarios normalizados
  igKpisList?: Array<{ key: string; label: string; ratio: number; score: number }>;
};




/** ===== Tipos ===== */
type ChatItem =
  | { kind: "text"; sender: "user" | "bot"; text: string }
  | { kind: "kpi" }
  | { kind: "legal"; id: string; frozen: boolean };

type ServerAction =
  | { action: "set_flag"; flag: "kpi" | "legal" | "landing"; value: boolean }
  | { action: "responder"; message: string }
  | { action: string; [k: string]: any };

const Chat: React.FC<ChatProps> = ({
  kpis,
  analisis = null,
  kpisFromAnalyze = {},
  pisCatalog = [],
  pisActiveFlags = {},
  latestYear = null,
  labelMap = {},

  // ⬇️ NUEVAS con defaults
  kpisFromIG = {},
  igComments = [],
  igKpisList = [],
}) => {
  // ...

 // ⬅️ recibe las props aquí

  const [connected, setConnected] = useState(false);
  const [messages, setMessages] = useState<ChatItem[]>([]);
  const [input, setInput] = useState("");
  const [showLanding, setShowLanding] = useState(true);
  const [loading, setLoading] = useState(false);

  // Control de “congelación” por-bloque LEGAL:
  // Mantiene qué bloque LEGAL está “activo” (interactivo) hasta que el usuario envíe 1 mensaje.
  const activeLegalIdRef = useRef<string | null>(null);
  const [lastScore, setLastScore] = useState<number | null>(null);

  // Datos para KPI/LEGAL
  const [ruc, setRuc] = useState("");
  const {
    loaded, simulate, grupos, derivados, scoreGlobal, decision, cobertura, gates, pd,
    applyLegalPartial
  } = useKpiScoringV2();

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<ChatWebSocket | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  /** === Helpers === */
  const uid = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const insertKpiBlock = () => {
    setMessages((p) => [...p, { kind: "kpi" }]);
  };

  const insertLegalBlock = () => {
    const id = uid();
    activeLegalIdRef.current = id; // este bloque queda interactivo hasta 1er mensaje del user
    setMessages((p) => [...p, { kind: "legal", id, frozen: false }]);
  };

  const freezeActiveLegalIfAny = () => {
    const id = activeLegalIdRef.current;
    if (!id) return;
    setMessages((prev) =>
      prev.map((item) =>
        item.kind === "legal" && item.id === id ? { ...item, frozen: true } : item
      )
    );
    activeLegalIdRef.current = null;
  };

  /** === Acciones del servidor (toggle -> inserción en historial) === */
const handleServerAction = (data: ServerAction) => {
  if (!data || typeof data !== "object" || !("action" in data)) return;

  switch (data.action) {
    case "set_flag":
      if (data.flag === "kpi" && data.value) insertKpiBlock();
      if (data.flag === "legal" && data.value) insertLegalBlock();
      if (data.flag === "landing") setShowLanding(!!data.value);
      return;

    case "responder":
      if (typeof data.message === "string") {
        setMessages((p) => [...p, { kind: "text", sender: "bot", text: data.message }]);
      }
      return;

    // ✅ Nuevo: guardar el score
    case "score_update":
      if (typeof (data as any).score === "number") {
        setLastScore(data.score);
        localStorage.setItem("last_score", String(data.score));
        console.log("Score guardado:", data.score);
      }
      return;

    default:
      return;
  }
};


  /** === Conexión WebSocket === */
  useEffect(() => {
    const options: ChatWsOptions = {
      onOpen: () => setConnected(true),
      onClose: () => setConnected(false),
      onError: () => setConnected(false),
      token: undefined,
      protocols: undefined,
      autoReconnect: true,
      maxRetries: Infinity,
      backoffMs: 1000,
      maxBackoffMs: 10000,
      maxQueue: 50,
    };

    const ws = new ChatWebSocket(
      "ws://localhost:8000/api/v1/ws",
      (msg) => {
        try {
          const data = typeof msg === "string" ? JSON.parse(msg) : msg;

          if (data && typeof data === "object" && "action" in data) {
            handleServerAction(data as ServerAction);
            setLoading(false);
            return;
          }

          if (data?.message && typeof data.message === "string") {
            setMessages((p) => [...p, { kind: "text", sender: "bot", text: data.message }]);
            setLoading(false);
            return;
          }

          if (typeof msg === "string") {
            setMessages((p) => [...p, { kind: "text", sender: "bot", text: msg }]);
          }
        } catch {
          if (typeof msg === "string") {
            setMessages((p) => [...p, { kind: "text", sender: "bot", text: msg }]);
          }
        } finally {
          setLoading(false);
        }
      },
      options
    );

    ws.connect(options.protocols);
    wsRef.current = ws;

    return () => {
      wsRef.current?.close(1000, "component unmount");
      wsRef.current = null;
    };
  }, []);

  /** === NUEVO: enviar al servidor el contexto de pis para que pueda decidir qué activar === */
  useEffect(() => {
    // Enviamos un paquete ligero; el servidor puede decidir qué KPIs activar en próximas respuestas
    try {
      if (wsRef.current) {
        wsRef.current.send(
          JSON.stringify({
            action: "context_financial",
            latestYear,
            pisCatalog,
            pisActiveFlags,
            hasAnalyze: !!analisis,
          })
        );
      }
    } catch {
      // noop
    }
  }, [analisis, pisCatalog, pisActiveFlags, latestYear]);
// === CONTEXTO IG: KPIs calculados + total de comentarios ===
  useEffect(() => {
    try {
      if (wsRef.current) {
        const igKpisKeys = kpisFromIG ? Object.keys(kpisFromIG) : [];
        wsRef.current.send(
          JSON.stringify({
            action: "context_ig",
            kpis_keys: igKpisKeys,             // ej: ["reputacion_digital", ...]
            comment_count: igComments?.length || 0,
          })
        );
      }
    } catch {
      // noop
    }
  }, [kpisFromIG, igComments]);

  /** Scroll al final en cada cambio del historial */
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  /** Si aparece algún KPI, dispara simulate si hace falta */
  useEffect(() => {
    const hasKpiBlock = messages.some((m) => m.kind === "kpi");
    if (hasKpiBlock && !loaded) simulate(ruc);
  }, [messages, loaded, ruc, simulate]);

  /** === Landing: chips que envían texto y cierran landing === */
  const handleGoRealtime = (msg?: string) => {
    if (msg) {
      setMessages((prev) => [...prev, { kind: "text", sender: "user", text: msg }]);
      wsRef.current?.send(msg);
      setLoading(true);
      // si hay un LEGAL activo (recién mostrado), tras este mensaje queda congelado
      freezeActiveLegalIfAny();
    }
    setShowLanding(false);
  };

  const handleGoKpi = () => {
    insertKpiBlock();
    setShowLanding(false);
    bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight, behavior: "smooth" });
  };

  /** === Envío desde input del chat === */
  const handleSend = (msgOrEvent?: string | React.FormEvent) => {
    let msg = "";

    if (typeof msgOrEvent === "string") {
      msg = msgOrEvent;
    } else {
      msgOrEvent?.preventDefault();
      msg = input.trim();
    }

    if (!msg) return;

    if (showLanding) setShowLanding(false);

    setMessages((prev) => [...prev, { kind: "text", sender: "user", text: msg }]);
    wsRef.current?.send(msg);
    setInput("");
    setLoading(true);

    // congela el último LEGAL activo (si lo había)
    freezeActiveLegalIfAny();
  };

  /** === Render === */
  return (
    <div className="card tone-chat card-chat">
      {/* HEADER */}
      <header className="chat-header">
        <h2>Chatbot</h2>
        <p>Interactúa con tu asistente</p>
      </header>

      {/* BODY */}
      <div className="chat-body" ref={bodyRef}>
        {/* Landing (no queda en historial) */}
        {showLanding && (
          <div className="message system-message">
            <Landing
              onGoKpi={handleGoKpi}
              onGoRealtime={handleGoRealtime} // debe llamar onGoRealtime("texto sugerido")
            />
          </div>
        )}

        {/* Historial */}
        {messages.map((m, i) => {
          if (m.kind === "text") {
            return (
              <div key={i} className={`chat-message ${m.sender}`}>
                {m.text}
              </div>
            );
          }

          if (m.kind === "legal") {
            return (
              <div key={m.id} className="message system-message" style={{ position: "relative" }}>
                {/* Capa para congelar interacción de ESTE bloque cuando m.frozen sea true */}
                {m.frozen && (
                  <div
                    style={{
                      position: "absolute",
                      inset: 0,
                      borderRadius: 10,
                      pointerEvents: "auto",
                      background: "transparent",
                    }}
                  />
                )}

                <div className="card tone-chat" style={{ marginBottom: 12 }}>
                  <div className="card-header">
                    <h3>Nómina de administradores</h3><span className="badge">Batch Judicial</span>
                  </div>
                  <div style={{ pointerEvents: m.frozen ? "none" : "auto" }}>
                    <LegalNomina
                      onUseInScoring={(partial) => applyLegalPartial(partial)}
                      defaultEmpresaRuc={ruc}
                      defaultRepresentantes={[]}
                    />
                  </div>
                </div>

                <div className="card tone-chat" style={{ marginBottom: 12 }}>
                  <div className="card-header">
                    <h3>Consulta SRI</h3><span className="badge">Mock + SRI</span>
                  </div>
                  <div style={{ pointerEvents: m.frozen ? "none" : "auto" }}>
                    <SRI ruc={ruc} onChangeRuc={setRuc} onApplyPartial={applyLegalPartial} />
                  </div>
                </div>
              </div>
            );
          }

          // m.kind === "kpi"
          // ==================== NUEVO: mostramos primero KPIs desde análisis multi-PDF (si existen) ====================
          if (m.kind === "kpi") {
            const hasAnalyzeKpis = kpisFromAnalyze && Object.keys(kpisFromAnalyze).length > 0;
            const hasLegacyKpis = !!(kpis && kpis.kpis && Object.keys(kpis.kpis).length > 0);
            const hasIgKpis = kpisFromIG && Object.keys(kpisFromIG).length > 0;

            // etiquetas legibles para IG (puedes mover esto arriba si prefieres)
            const igLabelMap: Record<string, string> = {
              reputacion_digital: "Reputación digital",
              intensidad_interaccion: "Intensidad de interacción",
              calidad_interaccion: "Calidad de interacción",
            };

            return (
              <div key={`kpi-${i}`} className="message system-message">
                {hasAnalyzeKpis ? (
                  <KpiGroups kpis={kpisFromAnalyze} labelMap={labelMap} />
                ) : null}

                {/* Bloque existente (flujo antiguo) — NO lo quitamos */}
                {hasLegacyKpis ? (
                  <KpiGroups kpis={kpis!.kpis} />
                ) : null}
                {/* ===== KPIs de Instagram ===== */}
                {hasIgKpis && (
                  <div className="card tone-chat kpi-section" style={{ marginTop: 12 }}>
                    <div className="kpi-section-head">
                      <h4>KPIs Instagram</h4>
                    </div>
                    <KpiGroups kpis={kpisFromIG} labelMap={igLabelMap} />
                  </div>
                )}

                {/* Mensaje solo si no hay ninguno de los dos */}
                {!hasAnalyzeKpis && !hasLegacyKpis ? (
                  <div className="chat-message bot">
                    No se encontraron KPIs en el PDF.
                  </div>
                ) : null}
              </div>
            );
          }

          return null;
        })}

        {/* Spinner escribiendo */}
        {loading && (
          <div className="chat-message bot typing">
            <FontAwesomeIcon icon={faSpinner} spin /> Escribiendo...
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* INPUT */}
      <form className="chat-input" onSubmit={handleSend}>
        <input
          type="text"
          placeholder={connected ? "Escribe un mensaje..." : "Conectando..."}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          disabled={!connected}
        />
        <button type="submit" className="send-btn" disabled={!connected}>Enviar</button>
      </form>
    </div>
  );
};

export default Chat;
