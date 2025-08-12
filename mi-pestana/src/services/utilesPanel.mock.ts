// src/services/utilesPanel.mock.ts
// Mock completo para Panel: búsqueda IG, info limpia, WS de comentarios (15),
// KPIs simples desde comentarios y persistencia en localStorage.

const BASE_URL = process.env.REACT_APP_API_URL ?? "http://localhost:8000";

// =========================================
// Fetch helper (lo dejamos por si lo usas)
// =========================================
export async function getJSON<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE_URL}${path}`, {
    headers: { Accept: "application/json" },
    ...init,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status} ${res.statusText} ${text}`);
  }
  return res.json() as Promise<T>;
}

// =========================================
// Tipos: búsqueda/usuario IG
// =========================================
export type InstagramSearchItem = {
  username: string;
  full_name: string | null;
  is_verified: boolean;
  id: string;
  profile_pic_url?: string | null;
  link?: string | null;
};

export type InstagramInfo = {
  id: string;
  username: string;
  full_name?: string | null;
  is_verified?: boolean;
  profile_pic_url?: string | null;
  followers_count?: number;
  following_count?: number;
  media_count?: number;
};

// =========================================
// Mocks de búsqueda y perfil IG
// =========================================
export async function searchInstagramUsers(q: string) {
  await delay(300);
  const base: InstagramSearchItem[] = [
    { id: "u_001", username: "cafeteria_andina", full_name: "Cafetería Andina", is_verified: false },
    { id: "u_002", username: "panaderia_la_espiga", full_name: "Panadería La Espiga", is_verified: false },
    { id: "u_003", username: "taller_riobamba", full_name: "Taller Riobamba", is_verified: false },
  ];
  const qn = q.toLowerCase();
  return base.filter(
    (u) => u.username.includes(qn) || (u.full_name ?? "").toLowerCase().includes(qn)
  );
}

export async function getInstagramInfo(idOrUsername: string) {
  await delay(250);
  const seed = hashToInt(idOrUsername);
  const info: InstagramInfo = {
    id: `mock_${idOrUsername}`,
    username: idOrUsername.replace(/^mock_/, ""),
    full_name: "PYME Demo",
    is_verified: false,
    profile_pic_url: null,
    followers_count: 200 + (seed % 800),
    following_count: 50 + (seed % 120),
    media_count: 30 + (seed % 90),
  };
  return info;
}

// =========================================
const KEY_SELECTED = "agenteia:selected_instagram";

export type SelectedInstagram = {
  platform: "instagram";
  id: string;
  username: string;
  fullName: string | null;
  profilePicUrl?: string | null;
  isVerified: boolean;
  followers?: number | null;
  following?: number | null;
  posts?: number | null;
};

export function saveSelectedInstagram(acc: SelectedInstagram) {
  localStorage.setItem(KEY_SELECTED, JSON.stringify(acc));
}
export function getSelectedInstagram(): SelectedInstagram | null {
  const raw = localStorage.getItem(KEY_SELECTED);
  if (!raw) return null;
  try { return JSON.parse(raw) as SelectedInstagram; } catch { return null; }
}
export function clearSelectedInstagram() {
  localStorage.removeItem(KEY_SELECTED);
}

// =========================================
// WebSocket (MOCK): comentarios IG
// =========================================

/** Parámetros para la extracción */
export type StreamOptions = {
  usernameOrId: string;
  maxPosts?: number;
  maxRequests?: number;
  maxCommentsPerPost?: number;
  sortBy?: "popular" | "recent";
};

// === Tipos de mensajes del backend (tu front ya los espera así) ===
export type StreamStarted = {
  type: "started";
  meta: {
    username_or_id: string;
    max_posts: number;
    max_requests: number;
    max_comments_per_post: number;
    sort_by: "popular" | "recent";
  };
};

export type StreamProgress = {
  type: "progress";
  collected: number;
  requestsUsed: number;
  lastPostCode?: string;
  lastBatchCount?: number;
};

export type StreamPostDone = {
  type: "post_done";
  post: { id: string; code?: string | null; comments_count: number };
};

// Comentario normalizado
export type WSComment = {
  post_code: string;
  post_id?: string;
  text: string;
  username: string;
  created_at?: string | number;
  like_count?: number;
};

export type StreamDone = {
  type: "done";
  summary: {
    postsVisited: number;
    requestsUsed: number;
    commentsTotal: number;
  };
  comments: WSComment[];
};

export type StreamError = { type: "error"; message: string };
export type StreamEvent = StreamStarted | StreamProgress | StreamPostDone | StreamDone | StreamError;

export type StreamHandlers = {
  onOpen?: () => void;
  onStarted?: (ev: StreamStarted) => void;
  onProgress?: (ev: StreamProgress) => void;
  onPostDone?: (ev: StreamPostDone) => void;
  onDone?: (ev: StreamDone) => void;
  onError?: (ev: StreamError) => void;
  onClose?: (ev: CloseEvent | { code?: number; reason?: string }) => void;
};

// === LocalStorage de comentarios ===
const IG_COMMENTS_KEY = "agenteia:ig_comments";
export function saveIgComments(comments: WSComment[]) {
  localStorage.setItem(IG_COMMENTS_KEY, JSON.stringify(comments));
}
export function getIgComments(): WSComment[] {
  const raw = localStorage.getItem(IG_COMMENTS_KEY);
  if (!raw) return [];
  try { return JSON.parse(raw) as WSComment[]; } catch { return []; }
}

// === Simulador de WS ===
export function connectInstagramCommentsStream(
  opts: StreamOptions,
  handlers: StreamHandlers = {}
) {
  // simulamos conexión abierta
  setTimeout(() => handlers.onOpen?.(), 10);

  // emit "started"
  const started: StreamStarted = {
    type: "started",
    meta: {
      username_or_id: opts.usernameOrId,
      max_posts: opts.maxPosts ?? 12,
      max_requests: opts.maxRequests ?? 30,
      max_comments_per_post: opts.maxCommentsPerPost ?? 100,
      sort_by: opts.sortBy ?? "popular",
    },
  };
  setTimeout(() => handlers.onStarted?.(started), 50);

  // Generar 15 comentarios realistas (mezcla de positivo/neutral/negativo)
  const comments = makeMockComments(15, opts.usernameOrId);

  // Emitimos 3 progresos como si vinieran en lotes de 5
  [5, 10, 15].forEach((n, i) => {
    setTimeout(() => {
      handlers.onProgress?.({
        type: "progress",
        collected: n,
        requestsUsed: 3 + i,
        lastPostCode: `POST_${i + 1}`,
        lastBatchCount: 5,
      });
    }, 200 + i * 200);
  });

  // Emit "post_done" (falso) 3 veces
  for (let i = 0; i < 3; i++) {
    setTimeout(() => {
      handlers.onPostDone?.({
        type: "post_done",
        post: { id: `post_${i + 1}`, code: `POST_${i + 1}`, comments_count: 5 },
      });
    }, 300 + i * 250);
  }

  // Al final, guardamos en local y emitimos "done"
  setTimeout(() => {
    saveIgComments(comments);
    const done: StreamDone = {
      type: "done",
      summary: { postsVisited: 3, requestsUsed: 6, commentsTotal: comments.length },
      comments,
    };
    handlers.onDone?.(done);
  }, 1100);

  // devolvemos interfaz de cierre compatible
  return {
    socket: null as any,
    close: () => handlers.onClose?.({ code: 1000, reason: "mock_close" }),
  };
}

export function streamCommentsAndCollect(
  opts: StreamOptions,
  progress?: Omit<StreamHandlers, "onDone" | "onClose" | "onError">
): Promise<StreamDone> {
  return new Promise<StreamDone>((resolve) => {
    connectInstagramCommentsStream(opts, {
      ...progress,
      onDone: (d) => resolve(d),
      onClose: () => {},
      onError: () => {},
    });
  });
}

// =========================================
// KPIs (pis) desde comentarios IG
// =========================================
export type KpiEntry = { ratio: number; score: number };

/**
 * Regresa 3 KPIs:
 * - reputacion_digital: sentimiento promedio [-1..1] -> [0..100]
 * - intensidad_interaccion: min(100, sqrt(n)*25) con n = #comentarios (15 ≈ 96.8)
 * - calidad_interaccion: promedio likes normalizado a [0..100] con clamp
 */
export function computeKpisFromComments(comments: WSComment[]): KpisFromIg {
  const n = comments.length;
  if (n === 0) {
    return {
      reputacion_digital: { ratio: 0, score: 0 },
      intensidad_interaccion: { ratio: 0, score: 0 },
      calidad_interaccion: { ratio: 0, score: 0 },
    };
  }

  // Sentimiento simple por diccionario
  const sVals = comments.map((c) => simpleSentimentScore(c.text)); // [-1..1]
  const avgS = sVals.reduce((a, b) => a + b, 0) / n;
  const rep = map01(avgS); // [0..100]

  // Intensidad: más comentarios => más puntuación (sube con raíz para no saturar)
  const intensidad = clamp(Math.sqrt(n) * 25, 0, 100);

  // Calidad: likes promedio -> normalizado
  const likes = comments.map((c) => c.like_count ?? 0);
  const avgLikes = likes.reduce((a, b) => a + b, 0) / n;
  // Normalizamos: 0 likes => 0; 50 likes => 100 (cap)
  const calidad = clamp((avgLikes / 50) * 100, 0, 100);

  return {
    reputacion_digital: { ratio: round(rep), score: round(rep) },
    intensidad_interaccion: { ratio: round(intensidad), score: round(intensidad) },
    calidad_interaccion: { ratio: round(calidad), score: round(calidad) },
  };
}

// =========================================
// (Opcional) KPIs financieros + guardado último PDF
// =========================================
export type BalanceKpis = {
  liquidez_corriente: { ratio: number | null; score: number | null };
  prueba_acida:      { ratio: number | null; score: number | null };
  endeudamiento:     { ratio: number | null; score: number | null };
  solvencia:         { ratio: number | null; score: number | null };
  apalancamiento:    { ratio: number | null; score: number | null };
  capital_trabajo:   { ratio: number | null; score: number | null };
};

export type ExtractedBalanceResponse = {
  is_balance: boolean;
  balance_confidence: number;
  fields: Record<string, number | null>;
  field_confidence: Record<string, number | null>;
  evidence_pages: Record<string, number[]>;
  extraction_model: string;
  doc_hash: string;
  notes: string[];
  kpis: BalanceKpis;
  saved_path?: string | null;
};

const KPIS_KEY = "agenteia:last_kpis";
export function saveLastKpis(payload: ExtractedBalanceResponse) {
  localStorage.setItem(KPIS_KEY, JSON.stringify(payload));
}
export function getLastKpis(): ExtractedBalanceResponse | null {
  const raw = localStorage.getItem(KPIS_KEY);
  if (!raw) return null;
  try { return JSON.parse(raw) as ExtractedBalanceResponse; } catch { return null; }
}

// =========================================
// Utils internos
// =========================================
function delay(ms: number) { return new Promise((r) => setTimeout(r, ms)); }
function hashToInt(s: string) {
  let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}
function clamp(x: number, a: number, b: number) { return Math.max(a, Math.min(b, x)); }
function round(x: number) { return Math.round(x * 10) / 10; }
function map01(v: number) { // [-1..1] -> [0..100]
  return clamp(((v + 1) / 2) * 100, 0, 100);
}

// Sentimiento súper simple: diccionario de palabras +/-
const POS = ["excelente","buen","buena","genial","recomiendo","delicioso","rápido","amable","fantástico","perfecto","gracias","encanta"];
const NEG = ["malo","pésimo","tarde","lento","frío","caro","horrible","nunca","queja","reclamo","error","terrible","decepcionado","sucio"];

function simpleSentimentScore(text: string): number {
  const t = (text || "").toLowerCase();
  let s = 0;
  POS.forEach(w => { if (t.includes(w)) s += 1; });
  NEG.forEach(w => { if (t.includes(w)) s -= 1; });
  // normalizamos aprox a [-1..1]
  return clamp(s / 4, -1, 1);
}

// Genera 15 comentarios variados
function makeMockComments(n: number, seedKey: string): WSComment[] {
  const baseTexts = [
    "Excelente atención, súper amable el personal. Recomiendo 💯",
    "El café delicioso, ambiente perfecto para trabajar.",
    "Llegó un poco tarde mi pedido, pero todo ok.",
    "Precios algo altos, pero la calidad es buena.",
    "La torta de chocolate es fantástica, me encanta.",
    "Servicio lento hoy, creo que estaban llenos.",
    "Muy buena experiencia, vuelvo pronto!",
    "El lugar estaba un poco sucio en la tarde.",
    "Gracias por la promo, salió perfecto.",
    "Demasiado caro para lo que ofrecen.",
    "Rápido y amable, 10/10.",
    "El producto llegó frío, me decepcionó.",
    "Me atendieron increíble, gran equipo.",
    "No vuelvo, fue una experiencia terrible.",
    "Todo excelente, sigan así.",
    "Buena relación calidad/precio.",
    "La compra online fue fácil y rápida.",
    "Horrible, un error tras otro.",
  ];
  const seed = hashToInt(seedKey);
  const out: WSComment[] = [];
  for (let i = 0; i < n; i++) {
    const pick = baseTexts[(seed + i) % baseTexts.length];
    out.push({
      post_code: `POST_${1 + Math.floor(i / 5)}`,
      post_id: `p_${1 + Math.floor(i / 5)}`,
      text: pick,
      username: `user_${(seed + i) % 1000}`,
      created_at: Date.now() - (n - i) * 3600_000,
      like_count: Math.floor((Math.abs(seed) + i * 7) % 60), // 0..59
    });
  }
  return out.slice(0, n);
}



// tipos ya existentes:
export type KpisFromIg = Record<string, { ratio: number; score: number }>;

// NUEVO: payload que enviará el Panel al padre cuando termine IG
export type IgKpisPayload = {
  kpisMap: KpisFromIg;
  kpisList: Array<{ key: string; label: string; ratio: number; score: number }>;
  comments: WSComment[]; // ya tienes WSComment definido arriba en el mock
};
