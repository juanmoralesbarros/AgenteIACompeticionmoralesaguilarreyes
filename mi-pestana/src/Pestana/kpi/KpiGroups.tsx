import React from "react";
import KpiCard from "./KpiCard";
import "./KpiGroups.css";
import type { BalanceKpis } from "../../services/utilesPanel";

const fmt = (x: number) =>
  Number.isInteger(x)
    ? String(x)
    : x.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Limpia títulos duplicados:
 * - Detecta A + A con/sin espacios: "liquidez corrienteliquidez corriente", "prueba ácida prueba ácida"
 * - Normaliza espacios múltiples
 * - Mantiene el casing original
 */
const cleanTitle = (raw: string) => {
  if (!raw) return "";

  // Normaliza espacios a uno
  const withSpaces = raw.trim().replace(/\s+/g, " ");
  const noSpaces = withSpaces.replace(/\s+/g, "");

  // Caso 1: duplicación exacta con espacios (A + A)
  if (withSpaces.length % 2 === 0) {
    const mid = withSpaces.length / 2;
    const a = withSpaces.slice(0, mid);
    const b = withSpaces.slice(mid);
    if (a === b) return a.trim();
  }

  // Caso 2: duplicación exacta sin espacios (A + A pegado)
  if (noSpaces.length % 2 === 0) {
    const half = noSpaces.length / 2;
    const a = noSpaces.slice(0, half);
    const b = noSpaces.slice(half);
    if (a === b) {
      // reconstruir “la mitad” respetando los espacios originales (aprox)
      // contamos caracteres no-espacio en withSpaces hasta 'half'
      let count = 0;
      let cutIdx = withSpaces.length;
      for (let i = 0; i < withSpaces.length; i++) {
        if (withSpaces[i] !== " ") count++;
        if (count === half) {
          cutIdx = i + 1; // incluir el último char contado
          break;
        }
      }
      return withSpaces.slice(0, cutIdx).trim();
    }
  }

  return withSpaces;
};

// ==== NUEVO: tipos flexibles para aceptar KPIs parciales o dinámicos ====
type KpiEntry = { ratio: number | null; score?: number | null };
type AnyKpis = Partial<BalanceKpis> | Record<string, KpiEntry>;
// =======================================================================

type Props = {
  grupos?: Record<string, any[]>;
  // Antes: kpis?: BalanceKpis | null;
  // Ahora aceptamos BalanceKpis (cerrado), parciales y mapas dinámicos:
  kpis?: AnyKpis | null;
  labelMap?: Record<string, string>;
  ratioUnit?: string;
};

const KpiGroups: React.FC<Props> = ({ grupos, kpis, labelMap, ratioUnit = "" }) => {
  // === Modo KPIs directo desde PDF ===
  if (kpis && Object.keys(kpis).length > 0) {
    const entries = Object.entries(kpis as Record<string, KpiEntry>);

    return (
      <div className="card tone-chat kpi-section">
        <div className="kpi-section-head">
          <h4>KPIs</h4>
        </div>
        <div className="kpi-grid">
          {entries
            .filter(([, v]) => v && (v.ratio != null || v.score != null))
            .map(([key, v]) => {
              const pretty =
                labelMap?.[key] ??
                key
                  .replaceAll("_", " ")
                  .replace(/\s+/g, " ")
                  .trim();
              const title = cleanTitle(pretty);

              const ratioTxt =
                v.ratio != null && Number.isFinite(v.ratio as number)
                  ? `${fmt(Number(v.ratio))}${ratioUnit ? ` ${ratioUnit}` : ""}`
                  : "—";

              return (
                <KpiCard
                  key={key}
                  title={title}
                  value={ratioTxt}
                  score={v.score ?? 0}
                  hint={undefined}
                  fuente="PDF"
                />
              );
            })}
        </div>
      </div>
    );
  }

  // === Modo por grupos (compatibilidad antigua) ===
  if (grupos && Object.keys(grupos).length > 0) {
    return (
      <>
        {Object.entries(grupos).map(([nombre, lista]) => (
          <div className="card tone-chat kpi-section" key={nombre}>
            <div className="kpi-section-head">
              <h4>KPIs {nombre}</h4>
            </div>
            <div className="kpi-grid">
              {lista.map((k: any) => (
                <KpiCard
                  key={k.key}
                  title={k.label}
                  value={`${Number.isFinite(k.raw) ? fmt(k.raw) : "—"} ${k.unidad || ""}`.trim()}
                  score={k.score ?? 0}
                  hint={k.hint}
                  fuente={k.fuente}
                />
              ))}
            </div>
          </div>
        ))}
      </>
    );
  }

  return null;
};

export default KpiGroups;
