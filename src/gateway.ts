// The gateway: one WebSocket, the `{op, t, d, s}` envelope and nothing else. It
// owns the heartbeat, the resume and the reconnection with growing backoff.
//
// It uses Node's global WebSocket (22+), so the SDK has no runtime dependency.
// The interface is deliberately the browser's.
import type { BotButton, AnnouncedCommand, Events, Session } from "./types.js";

/** `WebSocket.readyState` for an open socket. */
const OPEN = 1;
/** How long without any server frame before the connection is assumed dead. */
const NO_SIGNAL_MS = 90_000;
/** Deadline for a new socket to answer `hello`/`ready` before the attempt is abandoned. */
const NO_ANSWER_MS = 15_000;

/** Codes where retrying is pointless: the server refused the bot. */
const DEFINITIVE = new Set([4001, 4003, 4005]);
/** Another connection took over this bot: reconnecting would fight over it. */
const OTHER_CONNECTION = 4000;
/** Session closed (rotated token, disabled bot): it does not come back on its own. */
const SESSION_CLOSED = 4009;
/** Expired session: renew the token and come back. */
const SESSION_EXPIRED = 4002;

/**
 * Connection states the bot can observe.
 *
 * - `connecting` — socket being opened and the bot identified.
 * - `ready` — `ready` received; events are flowing.
 * - `reconnecting` — waiting out the backoff before trying again.
 * - `closed` — closed on purpose (`stop()`); no reconnect.
 * - `refused` — the server refused the bot; no reconnect.
 */
export type GatewayState =
  | "connecting"
  | "ready"
  | "reconnecting"
  | "closed"
  | "refused";

/** Everything the gateway needs from the bot, plus its hooks. */
export interface GatewayOptions {
  /** WebSocket URL from the discovery document. */
  url: string;
  /** Returns a valid session; called again when the current one expires. */
  session: () => Promise<Session>;
  /** Intents requested on `identify`. */
  intents: string[];
  /** Commands for the client's autocomplete; resent on every connection. */
  commands?: AnnouncedCommand[];
  /** Buttons of the bot's card; resent on every connection. */
  buttons?: BotButton[];
  /** Heartbeat interval in milliseconds, as told by the server. */
  heartbeatMs: number;
  /** Called for every dispatched event (op 0). */
  onEvent: <K extends keyof Events>(t: K, d: Events[K]) => void;
  /** Called on every state change, with an optional human-readable detail. */
  onState?: (state: GatewayState, detail?: string) => void;
  /** Diagnostic sink: one line per interesting step. */
  log?: (message: string) => void;
}

/** Gateway frame: `op` is mandatory, every other field depends on the op code. */
interface Envelope {
  op: number;
  t?: string;
  d?: unknown;
  s?: number;
}

/**
 * WebSocket client for the Vértice gateway.
 *
 * It speaks the `{op, t, d, s}` envelope: op 10 `hello`, op 2 `identify` (or
 * op 6 `resume`), op 1 heartbeat, op 11 heartbeat ack, op 0 dispatch and op 4
 * action. Heartbeat, session resume and reconnection with exponential backoff
 * are handled here, so bot authors never have to.
 *
 * One instance per bot: `connect()` resolves only after `ready` arrives.
 */
export class Gateway {
  #ws: WebSocket | null = null;
  #session: Session | null = null;
  #seq = 0;
  #heartbeat: ReturnType<typeof setInterval> | null = null;
  #watchdog: ReturnType<typeof setTimeout> | null = null;
  /** Deadline of the attempt in progress (waiting for `hello`/`ready`). */
  #deadline: ReturnType<typeof setTimeout> | null = null;
  /** Backoff timer between attempts. */
  #backoff: ReturnType<typeof setTimeout> | null = null;
  /** Wakes the backoff early, so `close()` can settle a sleeping `connect()`. */
  #wake: (() => void) | null = null;
  /** Connection cycle in progress; one at a time, no matter who asks. */
  #cycle: Promise<void> | null = null;
  #attempt = 0;
  #closed = false;
  #state: GatewayState = "connecting";

  /** @param options Endpoints, credentials and hooks used by the connection. */
  constructor(private readonly options: GatewayOptions) {}

  /** Current connection state. */
  get state(): GatewayState {
    return this.#state;
  }

  /** Session in use, or `null` before the first connection attempt. */
  get currentSession(): Session | null {
    return this.#session;
  }

  /**
   * Opens the socket and resolves once the bot is identified (`ready`).
   *
   * Transient failures — network drops, an unreachable server, a session that
   * could not be renewed, a gateway that never answers — are retried with
   * exponential backoff until the bot is ready. Only a definitive refusal (or
   * {@link close}) stops the loop.
   *
   * @returns A promise that settles when the gateway is truly ready.
   * @throws {Error} When the server refuses the bot or the gateway was closed.
   */
  connect(): Promise<void> {
    this.#closed = false;
    // Already identified: nothing to open, and a healthy socket is not replaced.
    if (this.#state === "ready") return Promise.resolve();
    if (this.#cycle) return this.#cycle;
    // A manual start begins with the short backoff again.
    this.#attempt = 0;
    return this.#startCycle();
  }

  /**
   * Starts a connection cycle, or joins the one already running.
   *
   * @returns The cycle promise; it settles on `ready`, on a definitive refusal
   * or when {@link close} is called.
   */
  #startCycle(): Promise<void> {
    if (this.#cycle) return this.#cycle;
    const cycle = this.#keepConnected().finally(() => {
      if (this.#cycle === cycle) this.#cycle = null;
    });
    this.#cycle = cycle;
    return cycle;
  }

  /**
   * Attempts the connection and retries until `ready` or a definitive refusal.
   *
   * Every failure comes back through here — including the ones that happen
   * before a socket exists, such as a session that could not be renewed. It is
   * a loop on purpose: a single retry used to end the reconnection, leaving the
   * bot offline for good.
   */
  async #keepConnected(): Promise<void> {
    for (;;) {
      // `close()` may have run while we were sleeping in the backoff.
      if (this.#closed) throw new Error("gateway closed");
      try {
        await this.#open();
        return;
      } catch (error) {
        if (this.#closed) throw error;
        await this.#waitBackoff(error);
      }
    }
  }

  /**
   * Waits out the backoff before the next attempt.
   *
   * The wait is interruptible: {@link close} wakes it, so a `connect()` call
   * sleeping here settles instead of hanging until the timer fires.
   *
   * @param error Failure that triggered the wait; it goes into the state detail.
   */
  async #waitBackoff(error: unknown): Promise<void> {
    this.#attempt += 1;
    const wait = Math.min(30_000, 500 * 2 ** Math.min(this.#attempt, 6));
    this.#change(
      "reconnecting",
      `${messageOf(error)}: back in ${wait} ms (attempt ${this.#attempt})`,
    );
    await new Promise<void>((resolve) => {
      this.#wake = () => {
        this.#wake = null;
        if (this.#backoff) clearTimeout(this.#backoff);
        this.#backoff = null;
        resolve();
      };
      this.#backoff = setTimeout(() => this.#wake?.(), wait);
      this.#backoff.unref?.();
    });
  }

  /**
   * Opens one socket attempt.
   *
   * Resolves on `ready` and rejects on any failure before it (socket error,
   * close, no answer within {@link NO_ANSWER_MS}, session error), which is
   * what lets {@link #keepConnected} decide when to try again.
   */
  async #open(): Promise<void> {
    this.#change("connecting");
    const session = await this.options.session();
    // `close()` may have run while the session was being fetched: do not open
    // a socket that nobody is waiting for.
    if (this.#closed) throw new Error("gateway closed");
    this.#session = session;
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const settle = (error?: Error) => {
        if (settled) return;
        settled = true;
        if (this.#deadline) clearTimeout(this.#deadline);
        this.#deadline = null;
        if (error) reject(error);
        else resolve();
      };

      let ws: WebSocket;
      try {
        ws = new WebSocket(this.options.url);
      } catch (error) {
        settle(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      this.#ws = ws;

      // A socket that opens but never answers would hang this attempt (and the
      // retry loop) forever; the deadline settles it as a failure.
      this.#deadline = setTimeout(() => {
        this.#deadline = null;
        if (this.#ws !== ws) return;
        try {
          ws.close(4000, "no answer");
        } catch {
          /* it had already dropped */
        }
        settle(new Error("the gateway did not answer `identify`"));
      }, NO_ANSWER_MS);
      this.#deadline.unref?.();

      ws.addEventListener("error", () => {
        if (this.#ws !== ws) return;
        settle(new Error("could not open the gateway"));
      });
      ws.addEventListener("message", (event) => {
        if (this.#ws !== ws) return;
        const envelope = this.#parse(event);
        if (!envelope) return;
        this.#armWatchdog();
        // hello: now it is safe to identify (or to resume, if a seq exists).
        if (envelope.op === 10) {
          this.#identify(ws, session);
          return;
        }
        this.#receive(envelope, () => settle());
      });
      ws.addEventListener("close", (event) => {
        // A close from a socket that is no longer the current one is residue
        // from a previous attempt: it must not touch the live connection.
        if (this.#ws !== ws) return;
        const wasReady = this.#state === "ready";
        const definitive = this.#onClose(event.code, event.reason);
        settle(
          new Error(
            this.#state === "closed"
              ? "gateway closed"
              : `gateway ${definitive ? "refused" : "dropped"} (${event.code})`,
          ),
        );
        // After `ready` there is no attempt left to fail — the loop already
        // returned — so a drop has to start a new cycle.
        if (!definitive && wasReady) {
          this.#cycle = null;
          void this.#startCycle().catch(() => {});
        }
      });
    });
  }

  /**
   * Sends `identify` (op 2) on a fresh connection, or `resume` (op 6) when a
   * sequence number from a previous connection is available.
   *
   * The payload keys (`sessao`, `intents`, `comandos`, `botoes`, `seq`) are the
   * server contract's and stay as they are.
   *
   * @param ws Socket already past `hello`.
   * @param session Session to present to the server.
   */
  #identify(ws: WebSocket, session: Session): void {
    const comandos = this.options.commands ?? [];
    const botoes = this.options.buttons ?? [];
    const envelope =
      this.#seq > 0
        ? {
            op: 6,
            d: { sessao: session.sessao, seq: this.#seq, comandos, botoes },
          }
        : {
            op: 2,
            d: {
              sessao: session.sessao,
              intents: this.options.intents,
              comandos,
              botoes,
            },
          };
    ws.send(JSON.stringify(envelope));
  }

  /**
   * Parses one socket frame, discarding anything that is not a valid envelope.
   *
   * @param event Raw `message` event from the socket.
   * @returns The envelope, or `null` when the payload is not JSON or has no `op`.
   */
  #parse(event: MessageEvent): Envelope | null {
    try {
      const raw =
        typeof event.data === "string" ? event.data : String(event.data);
      const envelope = JSON.parse(raw) as Envelope;
      return typeof envelope?.op === "number" ? envelope : null;
    } catch {
      return null;
    }
  }

  /**
   * Handles one gateway frame.
   *
   * op 0 is a dispatch, op 11 is the heartbeat ack and everything else is
   * ignored here.
   *
   * @param envelope Frame received from the socket.
   * @param onReady Called once, as soon as `ready` marks the bot as connected.
   */
  #receive(envelope: Envelope, onReady: () => void): void {
    if (envelope.op === 11) return;
    if (envelope.op !== 0 || !envelope.t) return;
    if (typeof envelope.s === "number") this.#seq = envelope.s;
    if (envelope.t === "ready") {
      this.#attempt = 0;
      this.#change("ready");
      this.#beat();
      onReady();
    }
    this.options.onEvent(
      envelope.t as keyof Events,
      envelope.d as Events[keyof Events],
    );
  }

  /**
   * Sends an action (op 4) to the gateway.
   *
   * Voice uses this for `join`, `leave` and `voice.signal`; the same route
   * carries `comandos` updates. The action name (`tipo` in the payload) is the
   * server contract's.
   *
   * @param type Action name understood by the server.
   * @param data Action payload, merged into `d`.
   * @throws {Error} When the gateway is not connected.
   */
  act(type: string, data: Record<string, unknown> = {}): void {
    const ws = this.#ws;
    if (!ws || ws.readyState !== OPEN)
      throw new Error("The gateway is not connected.");
    ws.send(JSON.stringify({ op: 4, d: { tipo: type, ...data } }));
  }

  /**
   * Closes the connection on purpose: it will not reconnect.
   *
   * @param code WebSocket close code sent to the server.
   * @param reason Human-readable reason sent to the server.
   */
  close(code = 1000, reason = "bot request"): void {
    this.#closed = true;
    this.#clearTimers();
    // Nothing else to wait for: wake a `connect()` that is sleeping in backoff.
    this.#wake?.();
    try {
      this.#ws?.close(code, reason);
    } catch {
      /* it was already closing */
    }
    // `#ws` is cleared by the close handler: it has to settle the attempt in
    // progress, otherwise a `connect()` waiting on it would never return.
    this.#change("closed");
  }

  /**
   * Stores the new state, notifies the bot and logs the detail, when there is one.
   *
   * @param state New connection state.
   * @param detail Optional human-readable explanation for logs and errors.
   */
  #change(state: GatewayState, detail?: string): void {
    this.#state = state;
    this.options.onState?.(state, detail);
    if (detail) this.options.log?.(`[${state}] ${detail}`);
  }

  /**
   * (Re)starts the heartbeat timer, sending op 1 with the last sequence number.
   *
   * The interval is left `unref`'d so it never keeps the process alive.
   */
  #beat(): void {
    if (this.#heartbeat) clearInterval(this.#heartbeat);
    this.#heartbeat = setInterval(() => {
      const ws = this.#ws;
      if (!ws || ws.readyState !== OPEN) return;
      ws.send(JSON.stringify({ op: 1, d: this.#seq }));
    }, this.options.heartbeatMs);
    this.#heartbeat.unref?.();
  }

  /**
   * With nothing from the server for more than 90 s, the connection died
   * silently (proxy, NAT). Drops it so the reconnect logic kicks in: it is the
   * same deadline the server uses.
   */
  #armWatchdog(): void {
    if (this.#watchdog) clearTimeout(this.#watchdog);
    this.#watchdog = setTimeout(() => {
      if (this.#state === "closed") return;
      this.options.log?.("no signal from the server; reconnecting");
      try {
        this.#ws?.close(4000, "no signal");
      } catch {
        /* it had already dropped */
      }
    }, NO_SIGNAL_MS);
    this.#watchdog.unref?.();
  }

  /**
   * Applies the close policy: stop for good or let the caller reconnect.
   *
   * @param code WebSocket close code.
   * @param reason Close reason, used in the log and in the state detail.
   * @returns `true` when the bot must stop; `false` when a retry makes sense.
   */
  #onClose(code: number, reason: string): boolean {
    this.#clearTimers();
    this.#ws = null;
    if (this.#closed) return true;
    if (DEFINITIVE.has(code)) {
      this.#change("refused", `${code}: ${reason}`);
      this.#closed = true;
      return true;
    }
    if (code === OTHER_CONNECTION) {
      this.#change("refused", "another connection took over this bot");
      this.#closed = true;
      return true;
    }
    if (code === SESSION_CLOSED) {
      this.#change(
        "refused",
        "the session was closed (rotated token or disabled bot)",
      );
      this.#closed = true;
      return true;
    }
    // 4002 (expired session) and network drops: renew the session and come back.
    return false;
  }

  /**
   * Clears the timers of a live connection (heartbeat, silence watch, attempt
   * deadline), so a closed gateway leaves no handles behind.
   *
   * The backoff timer is not touched here: it belongs to {@link #waitBackoff},
   * which is woken by {@link close}.
   */
  #clearTimers(): void {
    if (this.#heartbeat) clearInterval(this.#heartbeat);
    if (this.#watchdog) clearTimeout(this.#watchdog);
    if (this.#deadline) clearTimeout(this.#deadline);
    this.#heartbeat = null;
    this.#watchdog = null;
    this.#deadline = null;
  }
}

/**
 * Turns any thrown value into a printable message.
 *
 * @param error Value thrown or rejected.
 * @returns `error.message` for `Error`s, `String(error)` otherwise.
 */
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
