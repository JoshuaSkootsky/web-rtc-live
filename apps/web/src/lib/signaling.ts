import type {
  ClientMessage,
  ServerEvent,
  WithoutId,
} from "@live-video/protocol";

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: number;
}

type Listener = (event: ServerEvent) => void;

/**
 * Thin request/response layer over the signaling socket.
 *
 * Requests get a monotonically increasing id; the server echoes it on the
 * ack/error. Events (newProducer, peerJoined, …) fan out to listeners.
 */
export class Signaling {
  private ws: WebSocket | null = null;
  private nextId = 1;
  private pending = new Map<string, Pending>();
  private listeners = new Set<Listener>();

  static url(): string {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${location.host}/ws`;
  }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(Signaling.url());
      this.ws = ws;

      const onOpen = () => {
        cleanup();
        resolve();
      };
      const onError = () => {
        cleanup();
        reject(new Error("Could not reach the media server"));
      };
      const cleanup = () => {
        ws.removeEventListener("open", onOpen);
        ws.removeEventListener("error", onError);
      };

      ws.addEventListener("open", onOpen);
      ws.addEventListener("error", onError);
      ws.addEventListener("message", (event) => this.handle(event));
      ws.addEventListener("close", () =>
        this.failAll(new Error("Signaling socket closed")),
      );
    });
  }

  private handle(event: MessageEvent): void {
    let message: ServerEvent;
    try {
      message = JSON.parse(String(event.data)) as ServerEvent;
    } catch {
      return;
    }

    if (message.type === "ack" || message.type === "error") {
      const id = "id" in message ? message.id : undefined;
      if (id) {
        const pending = this.pending.get(id);
        if (pending) {
          this.pending.delete(id);
          window.clearTimeout(pending.timer);
          if (message.type === "ack") pending.resolve(message.data);
          else pending.reject(new Error(message.message));
          return;
        }
      }
      if (message.type === "error") {
        for (const listener of this.listeners) listener(message);
        return;
      }
    }

    for (const listener of this.listeners) listener(message);
  }

  request<T>(message: WithoutId<ClientMessage>): Promise<T> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("Not connected"));
    }

    const id = String(this.nextId++);
    return new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for ${message.type}`));
      }, 10_000);

      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });
      ws.send(JSON.stringify({ ...message, id }));
    });
  }

  on(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  close(): void {
    this.failAll(new Error("Closed"));
    this.ws?.close();
    this.ws = null;
  }

  private failAll(error: Error): void {
    for (const pending of this.pending.values()) {
      window.clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}
