// The gateway: one WebSocket, the `{op, t, d, s}` envelope and nothing else. It
// owns the heartbeat, the resume and the reconnection with growing backoff.
//
// It uses Node's global WebSocket (22+), so the SDK has no runtime dependency.
// The interface is deliberately the browser's.
import type { BotaoDeBot,
  ComandoAnunciado, Eventos, Sessao } from "./tipos.js";

/** `WebSocket.readyState` for an open socket. */
const ABERTO = 1;
/** How long without any server frame before the connection is assumed dead. */
const SEM_SINAL_MS = 90_000;
/** Deadline for a new socket to answer `hello`/`ready` before the attempt is abandoned. */
const SEM_RESPOSTA_MS = 15_000;

/** Codes where retrying is pointless: the server refused the bot. */
const DEFINITIVOS = new Set([4001, 4003, 4005]);
/** Another connection took over this bot: reconnecting would fight over it. */
const OUTRA_CONEXAO = 4000;
/** Session closed (rotated token, disabled bot): it does not come back on its own. */
const SESSAO_ENCERRADA = 4009;
/** Expired session: renew the token and come back. */
const SESSAO_EXPIRADA = 4002;

/**
 * Connection states the bot can observe.
 *
 * - `conectando` — socket being opened and the bot identified.
 * - `pronto` — `ready` received; events are flowing.
 * - `reconectando` — waiting out the backoff before trying again.
 * - `encerrado` — closed on purpose (`stop()`); no reconnect.
 * - `recusado` — the server refused the bot; no reconnect.
 */
export type EstadoDoGateway =
  | "conectando"
  | "pronto"
  | "reconectando"
  | "encerrado"
  | "recusado";

/** Everything the gateway needs from the bot, plus its hooks. */
export interface OpcoesGateway {
  /** WebSocket URL from the discovery document. */
  url: string;
  /** Returns a valid session; called again when the current one expires. */
  sessao: () => Promise<Sessao>;
  /** Intents requested on `identify`. */
  intents: string[];
  /** Commands for the client's autocomplete; resent on every connection. */
  comandos?: ComandoAnunciado[];
  /** Botões do card do bot; resent on every connection. */
  botoes?: BotaoDeBot[];
  /** Heartbeat interval in milliseconds, as told by the server. */
  heartbeatMs: number;
  /** Called for every dispatched event (op 0). */
  aoEvento: <K extends keyof Eventos>(t: K, d: Eventos[K]) => void;
  /** Called on every state change, with an optional human-readable detail. */
  aoEstado?: (estado: EstadoDoGateway, detalhe?: string) => void;
  /** Diagnostic sink: one line per interesting step. */
  log?: (mensagem: string) => void;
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
 * One instance per bot: `conectar()` resolves only after `ready` arrives.
 */
export class Gateway {
  #ws: WebSocket | null = null;
  #sessao: Sessao | null = null;
  #seq = 0;
  #batida: ReturnType<typeof setInterval> | null = null;
  #vigia: ReturnType<typeof setTimeout> | null = null;
  /** Deadline of the attempt in progress (waiting for `hello`/`ready`). */
  #prazo: ReturnType<typeof setTimeout> | null = null;
  /** Backoff timer between attempts. */
  #recuo: ReturnType<typeof setTimeout> | null = null;
  /** Wakes the backoff early, so `fechar()` can settle a sleeping `conectar()`. */
  #acordar: (() => void) | null = null;
  /** Connection cycle in progress; one at a time, no matter who asks. */
  #corrida: Promise<void> | null = null;
  #tentativa = 0;
  #encerrado = false;
  #estado: EstadoDoGateway = "conectando";

  /** @param opcoes Endpoints, credentials and hooks used by the connection. */
  constructor(private readonly opcoes: OpcoesGateway) {}

  /** Current connection state. */
  get estado(): EstadoDoGateway {
    return this.#estado;
  }

  /** Session in use, or `null` before the first connection attempt. */
  get sessaoAtual(): Sessao | null {
    return this.#sessao;
  }

  /**
   * Opens the socket and resolves once the bot is identified (`ready`).
   *
   * Transient failures — network drops, an unreachable server, a session that
   * could not be renewed, a gateway that never answers — are retried with
   * exponential backoff until the bot is ready. Only a definitive refusal (or
   * {@link fechar}) stops the loop.
   *
   * @returns A promise that settles when the gateway is truly ready.
   * @throws {Error} When the server refuses the bot or the gateway was closed.
   */
  conectar(): Promise<void> {
    this.#encerrado = false;
    // Already identified: nothing to open, and a healthy socket is not replaced.
    if (this.#estado === "pronto") return Promise.resolve();
    if (this.#corrida) return this.#corrida;
    // A manual start begins with the short backoff again.
    this.#tentativa = 0;
    return this.#iniciarCiclo();
  }

  /**
   * Starts a connection cycle, or joins the one already running.
   *
   * @returns The cycle promise; it settles on `ready`, on a definitive refusal
   * or when {@link fechar} is called.
   */
  #iniciarCiclo(): Promise<void> {
    if (this.#corrida) return this.#corrida;
    const corrida = this.#manterConectado().finally(() => {
      if (this.#corrida === corrida) this.#corrida = null;
    });
    this.#corrida = corrida;
    return corrida;
  }

  /**
   * Attempts the connection and retries until `ready` or a definitive refusal.
   *
   * Every failure comes back through here — including the ones that happen
   * before a socket exists, such as a session that could not be renewed. It is
   * a loop on purpose: a single retry used to end the reconnection, leaving the
   * bot offline for good.
   */
  async #manterConectado(): Promise<void> {
    for (;;) {
      // `fechar()` may have run while we were sleeping in the backoff.
      if (this.#encerrado) throw new Error("gateway encerrado");
      try {
        await this.#abrir();
        return;
      } catch (erro) {
        if (this.#encerrado) throw erro;
        await this.#esperarRecuo(erro);
      }
    }
  }

  /**
   * Waits out the backoff before the next attempt.
   *
   * The wait is interruptible: {@link fechar} wakes it, so a `conectar()` call
   * sleeping here settles instead of hanging until the timer fires.
   *
   * @param erro Failure that triggered the wait; it goes into the state detail.
   */
  async #esperarRecuo(erro: unknown): Promise<void> {
    this.#tentativa += 1;
    const espera = Math.min(30_000, 500 * 2 ** Math.min(this.#tentativa, 6));
    this.#mudar(
      "reconectando",
      `${mensagemDe(erro)}: volta em ${espera} ms (tentativa ${this.#tentativa})`,
    );
    await new Promise<void>((resolver) => {
      this.#acordar = () => {
        this.#acordar = null;
        if (this.#recuo) clearTimeout(this.#recuo);
        this.#recuo = null;
        resolver();
      };
      this.#recuo = setTimeout(() => this.#acordar?.(), espera);
      this.#recuo.unref?.();
    });
  }

  /**
   * Opens one socket attempt.
   *
   * Resolves on `ready` and rejects on any failure before it (socket error,
   * close, no answer within {@link SEM_RESPOSTA_MS}, session error), which is
   * what lets {@link #manterConectado} decide when to try again.
   */
  async #abrir(): Promise<void> {
    this.#mudar("conectando");
    const sessao = await this.opcoes.sessao();
    // `fechar()` may have run while the session was being fetched: do not open
    // a socket that nobody is waiting for.
    if (this.#encerrado) throw new Error("gateway encerrado");
    this.#sessao = sessao;
    return new Promise<void>((resolver, rejeitar) => {
      let concluido = false;
      const concluir = (erro?: Error) => {
        if (concluido) return;
        concluido = true;
        if (this.#prazo) clearTimeout(this.#prazo);
        this.#prazo = null;
        if (erro) rejeitar(erro);
        else resolver();
      };

      let ws: WebSocket;
      try {
        ws = new WebSocket(this.opcoes.url);
      } catch (erro) {
        concluir(erro instanceof Error ? erro : new Error(String(erro)));
        return;
      }
      this.#ws = ws;

      // A socket that opens but never answers would hang this attempt (and the
      // retry loop) forever; the deadline settles it as a failure.
      this.#prazo = setTimeout(() => {
        this.#prazo = null;
        if (this.#ws !== ws) return;
        try {
          ws.close(4000, "sem resposta");
        } catch {
          /* it had already dropped */
        }
        concluir(new Error("o gateway não respondeu ao `identify`"));
      }, SEM_RESPOSTA_MS);
      this.#prazo.unref?.();

      ws.addEventListener("error", () => {
        if (this.#ws !== ws) return;
        concluir(new Error("não consegui abrir o gateway"));
      });
      ws.addEventListener("message", (evento) => {
        if (this.#ws !== ws) return;
        const envelope = this.#ler(evento);
        if (!envelope) return;
        this.#armarVigia();
        // hello: now it is safe to identify (or to resume, if a seq exists).
        if (envelope.op === 10) {
          this.#identificar(ws, sessao);
          return;
        }
        this.#receber(envelope, () => concluir());
      });
      ws.addEventListener("close", (evento) => {
        // A close from a socket that is no longer the current one is residue
        // from a previous attempt: it must not touch the live connection.
        if (this.#ws !== ws) return;
        const estavaPronto = this.#estado === "pronto";
        const definitivo = this.#aoFechar(evento.code, evento.reason);
        concluir(
          new Error(
            this.#estado === "encerrado"
              ? "gateway encerrado"
              : `gateway ${definitivo ? "recusado" : "caiu"} (${evento.code})`,
          ),
        );
        // After `ready` there is no attempt left to fail — the loop already
        // returned — so a drop has to start a new cycle.
        if (!definitivo && estavaPronto) {
          this.#corrida = null;
          void this.#iniciarCiclo().catch(() => {});
        }
      });
    });
  }

  /**
   * Sends `identify` (op 2) on a fresh connection, or `resume` (op 6) when a
   * sequence number from a previous connection is available.
   *
   * @param ws Socket already past `hello`.
   * @param sessao Session to present to the server.
   */
  #identificar(ws: WebSocket, sessao: Sessao): void {
    const comandos = this.opcoes.comandos ?? [];
    const botoes = this.opcoes.botoes ?? [];
    const envelope =
      this.#seq > 0
        ? { op: 6, d: { sessao: sessao.sessao, seq: this.#seq, comandos, botoes } }
        : {
            op: 2,
            d: {
              sessao: sessao.sessao,
              intents: this.opcoes.intents,
              comandos,
              botoes,
            },
          };
    ws.send(JSON.stringify(envelope));
  }

  /**
   * Parses one socket frame, discarding anything that is not a valid envelope.
   *
   * @param evento Raw `message` event from the socket.
   * @returns The envelope, or `null` when the payload is not JSON or has no `op`.
   */
  #ler(evento: MessageEvent): Envelope | null {
    try {
      const bruto = typeof evento.data === "string" ? evento.data : String(evento.data);
      const envelope = JSON.parse(bruto) as Envelope;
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
   * @param aoPronto Called once, as soon as `ready` marks the bot as connected.
   */
  #receber(envelope: Envelope, aoPronto: () => void): void {
    if (envelope.op === 11) return;
    if (envelope.op !== 0 || !envelope.t) return;
    if (typeof envelope.s === "number") this.#seq = envelope.s;
    if (envelope.t === "ready") {
      this.#tentativa = 0;
      this.#mudar("pronto");
      this.#bater();
      aoPronto();
    }
    this.opcoes.aoEvento(
      envelope.t as keyof Eventos,
      envelope.d as Eventos[keyof Eventos],
    );
  }

  /**
   * Sends an action (op 4) to the gateway.
   *
   * Voice uses this for `voz.entrar`, `voz.sair` and `voice.signal`; the same
   * route carries `comandos` updates.
   *
   * @param tipo Action name understood by the server.
   * @param dados Action payload, merged into `d`.
   * @throws {Error} When the gateway is not connected.
   */
  agir(tipo: string, dados: Record<string, unknown> = {}): void {
    const ws = this.#ws;
    if (!ws || ws.readyState !== ABERTO)
      throw new Error("O gateway não está conectado.");
    ws.send(JSON.stringify({ op: 4, d: { tipo, ...dados } }));
  }

  /**
   * Closes the connection on purpose: it will not reconnect.
   *
   * @param codigo WebSocket close code sent to the server.
   * @param motivo Human-readable reason sent to the server.
   */
  fechar(codigo = 1000, motivo = "pedido do bot"): void {
    this.#encerrado = true;
    this.#limpar();
    // Nothing else to wait for: wake a `conectar()` that is sleeping in backoff.
    this.#acordar?.();
    try {
      this.#ws?.close(codigo, motivo);
    } catch {
      /* it was already closing */
    }
    // `#ws` is cleared by the close handler: it has to settle the attempt in
    // progress, otherwise a `conectar()` waiting on it would never return.
    this.#mudar("encerrado");
  }

  /**
   * Stores the new state, notifies the bot and logs the detail, when there is one.
   *
   * @param estado New connection state.
   * @param detalhe Optional human-readable explanation for logs and errors.
   */
  #mudar(estado: EstadoDoGateway, detalhe?: string): void {
    this.#estado = estado;
    this.opcoes.aoEstado?.(estado, detalhe);
    if (detalhe) this.opcoes.log?.(`[${estado}] ${detalhe}`);
  }

  /**
   * (Re)starts the heartbeat timer, sending op 1 with the last sequence number.
   *
   * The interval is left `unref`'d so it never keeps the process alive.
   */
  #bater(): void {
    if (this.#batida) clearInterval(this.#batida);
    this.#batida = setInterval(() => {
      const ws = this.#ws;
      if (!ws || ws.readyState !== ABERTO) return;
      ws.send(JSON.stringify({ op: 1, d: this.#seq }));
    }, this.opcoes.heartbeatMs);
    this.#batida.unref?.();
  }

  /**
   * With nothing from the server for more than 90 s, the connection died
   * silently (proxy, NAT). Drops it so the reconnect logic kicks in: it is the
   * same deadline the server uses.
   */
  #armarVigia(): void {
    if (this.#vigia) clearTimeout(this.#vigia);
    this.#vigia = setTimeout(() => {
      if (this.#estado === "encerrado") return;
      this.opcoes.log?.("sem sinal do servidor; reconectando");
      try {
        this.#ws?.close(4000, "sem sinal");
      } catch {
        /* it had already dropped */
      }
    }, SEM_SINAL_MS);
    this.#vigia.unref?.();
  }

  /**
   * Applies the close policy: stop for good or let the caller reconnect.
   *
   * @param codigo WebSocket close code.
   * @param motivo Close reason, used in the log and in the state detail.
   * @returns `true` when the bot must stop; `false` when a retry makes sense.
   */
  #aoFechar(codigo: number, motivo: string): boolean {
    this.#limpar();
    this.#ws = null;
    if (this.#encerrado) return true;
    if (DEFINITIVOS.has(codigo)) {
      this.#mudar("recusado", `${codigo}: ${motivo}`);
      this.#encerrado = true;
      return true;
    }
    if (codigo === OUTRA_CONEXAO) {
      this.#mudar("recusado", "outra conexão assumiu este bot");
      this.#encerrado = true;
      return true;
    }
    if (codigo === SESSAO_ENCERRADA) {
      this.#mudar("recusado", "a sessão foi encerrada (token girado ou bot desativado)");
      this.#encerrado = true;
      return true;
    }
    // 4002 (expired session) and network drops: renew the session and come back.
    return false;
  }

  /**
   * Clears the timers of a live connection (heartbeat, silence watch, attempt
   * deadline), so a closed gateway leaves no handles behind.
   *
   * The backoff timer is not touched here: it belongs to {@link #esperarRecuo},
   * which is woken by {@link fechar}.
   */
  #limpar(): void {
    if (this.#batida) clearInterval(this.#batida);
    if (this.#vigia) clearTimeout(this.#vigia);
    if (this.#prazo) clearTimeout(this.#prazo);
    this.#batida = null;
    this.#vigia = null;
    this.#prazo = null;
  }
}

/**
 * Turns any thrown value into a printable message.
 *
 * @param erro Value thrown or rejected.
 * @returns `erro.message` for `Error`s, `String(erro)` otherwise.
 */
const mensagemDe = (erro: unknown): string =>
  erro instanceof Error ? erro.message : String(erro);
