export type ChatWsOptions = {
  onOpen?: () => void;
  onClose?: (ev?: CloseEvent) => void;
  onError?: (ev?: Event) => void;
  /** Token opcional que se añade como query param ?token=... */
  token?: string;
  /** Protocolos opcionales del WS */
  protocols?: string | string[];
  /** Reintentos automáticos (true por defecto) */
  autoReconnect?: boolean;
  /** Máximo número de reintentos (Infinity por defecto) */
  maxRetries?: number;
  /** Backoff inicial en ms (1000 por defecto) */
  backoffMs?: number;
  /** Backoff máximo en ms (10000 por defecto) */
  maxBackoffMs?: number;
  /** Tamaño máximo de cola (50 por defecto) */
  maxQueue?: number;
};

export class ChatWebSocket {
  private socket: WebSocket | null = null;
  private baseUrl: string;
  private url: string;
  private onMessageCallback: (msg: any) => void;
  private onOpenCallback?: () => void;
  private onCloseCallback?: (ev?: CloseEvent) => void;
  private onErrorCallback?: (ev?: Event) => void;

  // Reconexión
  private autoReconnect: boolean;
  private retries = 0;
  private maxRetries: number;
  private backoffMs: number;
  private maxBackoffMs: number;
  private reconnectTimer?: number;
  private manualClose = false;

  // Cola de mensajes
  private queue: string[] = [];
  private maxQueue: number;

  constructor(
    url: string,
    onMessage: (msg: any) => void,
    options: ChatWsOptions = {}
  ) {
    this.baseUrl = url;
    this.url = options.token ? this.appendToken(url, options.token) : url;

    this.onMessageCallback = onMessage;
    this.onOpenCallback = options.onOpen;
    this.onCloseCallback = options.onClose;
    this.onErrorCallback = options.onError;

    this.autoReconnect = options.autoReconnect ?? true;
    this.maxRetries = options.maxRetries ?? Infinity;
    this.backoffMs = options.backoffMs ?? 1000;
    this.maxBackoffMs = options.maxBackoffMs ?? 10000;
    this.maxQueue = options.maxQueue ?? 50;
  }

  private appendToken(url: string, token: string) {
    try {
      const u = new URL(url);
      u.searchParams.set("token", token);
      return u.toString();
    } catch {
      // Si es relativo, intenta concatenar de forma simple
      const sep = url.includes("?") ? "&" : "?";
      return `${url}${sep}token=${encodeURIComponent(token)}`;
    }
  }

  connect(protocols?: string | string[]) {
    // Evita doble conexión
    if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) {
      return;
    }

    this.manualClose = false;
    this.socket = protocols ? new WebSocket(this.url, protocols) : new WebSocket(this.url);

    this.socket.onopen = () => {
      console.log("✅ WS conectado");
      this.retries = 0; // reset backoff
      this.flushQueue();
      this.onOpenCallback?.();
    };

    this.socket.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        this.onMessageCallback(data);
      } catch {
        this.onMessageCallback(event.data);
      }
    };

    this.socket.onerror = (err) => {
      console.error("❌ Error en WS:", err);
      this.onErrorCallback?.(err);
    };

    this.socket.onclose = (ev) => {
      console.log("🔌 WS cerrado", ev?.code, ev?.reason);
      this.onCloseCallback?.(ev);
      this.socket = null;

      if (!this.manualClose && this.autoReconnect && this.retries < this.maxRetries) {
        const delay = Math.min(this.maxBackoffMs, this.backoffMs * Math.pow(2, this.retries));
        this.retries += 1;
        this.reconnectTimer = window.setTimeout(() => {
          console.log(`↻ Reintentando WS (#${this.retries})…`);
          this.connect();
        }, delay);
      }
    };
  }

  /** Enviar string; si no está OPEN, lo encola */
  send(message: string) {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(message);
      return;
    }
    // Encolar si aún no abre
    if (this.queue.length >= this.maxQueue) {
      // descartar el más antiguo para no crecer indefinidamente
      this.queue.shift();
    }
    this.queue.push(message);
  }

  /** Enviar JSON con stringify seguro */
  sendJSON(obj: unknown) {
    try {
      this.send(JSON.stringify(obj));
    } catch (e) {
      console.error("No se pudo serializar el objeto a JSON:", e);
    }
  }

  /** ¿Socket abierto? */
  isOpen() {
    return !!this.socket && this.socket.readyState === WebSocket.OPEN;
  }

  /** Cierre manual: desactiva reconexión y limpia timers */
  close(code?: number, reason?: string) {
    this.manualClose = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    if (this.socket) {
      try {
        this.socket.close(code, reason);
      } catch {}
      this.socket = null;
    }
  }

  /** Limpia y envía cola cuando abre */
  private flushQueue() {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    while (this.queue.length) {
      const msg = this.queue.shift();
      if (msg !== undefined) this.socket.send(msg);
    }
  }

  /** Permite actualizar token y rearmar URL (ej. tras login/refresh) */
  updateToken(token?: string) {
    this.url = token ? this.appendToken(this.baseUrl, token) : this.baseUrl;
  }
}
