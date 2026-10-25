// Bot HTTP layer: discovery, session and the message routes. Dependency-free:
// `fetch` is global on Node 22+.
import type { Descoberta, Intencao, Mensagem, Sessao } from "./tipos.js";

/**
 * Error thrown for every non-2xx response from the bot API.
 *
 * It carries the HTTP status and, when the server sends one, the machine-readable
 * `codigo` (e.g. `"canal"`, `"voz"`), so callers can react to the cause instead
 * of parsing the message.
 */
export class ErroDaApi extends Error {
  /**
   * @param mensagem Human-readable message taken from the server payload.
   * @param status HTTP status code of the failed response.
   * @param codigo Server error code, when the payload provided one.
   */
  constructor(
    mensagem: string,
    readonly status: number,
    readonly codigo: string | null = null,
  ) {
    super(mensagem);
    this.name = "ErroDaApi";
  }
}

/** Credentials and transport used by every {@link Http} call. */
export interface OpcoesHttp {
  /** Server base URL, e.g. `https://vertice.example` (default: `http://localhost:8080`). */
  baseUrl?: string;
  /** Bot token (`vtb_…`), copied from the admin panel. */
  token: string;
  /** Injectable for tests; defaults to the global `fetch`. */
  fetch?: typeof fetch;
}

/** Trailing slashes, removed so every path can safely start with `/`. */
const SEM_BARRA = /\/+$/;

/**
 * Minimal HTTP client for the `/api/bots/*` routes.
 *
 * Requests authenticate as `Bot <token>` until a session exists, then as
 * `Bearer <sessao>` — the form the server expects on message routes. There is
 * no runtime dependency: it uses the global `fetch` from Node 22+.
 */
export class Http {
  readonly #base: string;
  readonly #token: string;
  readonly #fetch: typeof fetch;

  /**
   * @param options Base URL, bot token and an optional `fetch` implementation.
   * @throws {Error} When the token is missing or empty.
   */
  constructor({ baseUrl = "http://localhost:8080", token, fetch: buscar }: OpcoesHttp) {
    if (!token) throw new Error("Falta o token do bot (o `vtb_…` do painel).");
    this.#base = baseUrl.replace(SEM_BARRA, "");
    this.#token = token;
    this.#fetch = buscar ?? globalThis.fetch;
  }

  /**
   * Performs a JSON request and unwraps the response.
   *
   * @typeParam T Expected shape of the response body.
   * @param caminho Path relative to the base URL (e.g. `/api/bots/gateway`).
   * @param options HTTP method, session token and JSON body.
   * @returns The parsed body, or `null` when the server sent no content.
   * @throws {ErroDaApi} When the response status is not 2xx.
   */
  async #pedir<T>(
    caminho: string,
    {
      metodo = "GET",
      sessao,
      corpo,
    }: { metodo?: string; sessao?: string; corpo?: unknown } = {},
  ): Promise<T> {
    const cabecalhos: Record<string, string> = {
      Accept: "application/json",
      // The bot token always works; the session only once one is in hand.
      Authorization: sessao ? `Bearer ${sessao}` : `Bot ${this.#token}`,
    };
    let envio: string | undefined;
    if (corpo !== undefined) {
      cabecalhos["Content-Type"] = "application/json";
      envio = JSON.stringify(corpo);
    }
    const resposta = await this.#fetch(this.#base + caminho, {
      method: metodo,
      headers: cabecalhos,
      body: envio,
    });
    const texto = await resposta.text();
    let dados: unknown = null;
    try {
      dados = texto ? JSON.parse(texto) : null;
    } catch {
      dados = null;
    }
    if (!resposta.ok) {
      const erro = (dados ?? {}) as { erro?: string; codigo?: string };
      throw new ErroDaApi(
        erro.erro ?? `O servidor respondeu ${resposta.status}.`,
        resposta.status,
        erro.codigo ?? null,
      );
    }
    return dados as T;
  }

  /**
   * Fetches the discovery document: what this bot may do, as configured in the panel.
   *
   * @returns Channels, intents, ICE servers and rate limits granted to the bot.
   * @throws {ErroDaApi} When the token is rejected.
   */
  descobrir(): Promise<Descoberta> {
    return this.#pedir<Descoberta>("/api/bots/gateway");
  }

  /**
   * Exchanges the bot token for a short-lived session (15 minutes).
   *
   * The SDK renews it on its own shortly before it expires.
   *
   * @returns The new session and its expiry.
   * @throws {ErroDaApi} When the token is invalid or the bot is disabled.
   */
  abrirSessao(): Promise<Sessao> {
    return this.#pedir<Sessao>("/api/bots/session", { metodo: "POST" });
  }

  /**
   * Posts a text message over HTTP (the gateway can do the same over WebSocket).
   *
   * @param code Channel code.
   * @param texto Message content.
   * @param sessao Session token; when absent, the bot token is used.
   * @returns The message the server created (id, timestamp, …).
   * @throws {ErroDaApi} When the channel does not exist or the bot cannot post.
   */
  async enviar(code: string, texto: string, sessao?: string): Promise<Mensagem> {
    const resposta = await this.#pedir<{ mensagem: Mensagem }>(
      `/api/bots/channels/${encodeURIComponent(code)}/messages`,
      { metodo: "POST", sessao, corpo: { content: texto } },
    );
    return resposta.mensagem;
  }

  /**
   * Reads one page of channel history (up to 100 messages).
   *
   * @param code Channel code.
   * @param options `antesDe` to page backwards; `sessao` to authenticate with a session.
   * @returns The page, plus `temMais` telling whether another page exists.
   * @throws {ErroDaApi} When the bot cannot read the channel.
   */
  historico(
    code: string,
    { antesDe, sessao }: { antesDe?: number; sessao?: string } = {},
  ): Promise<{ sala: string; mensagens: Mensagem[]; temMais: boolean }> {
    const consulta = antesDe ? `?antesDe=${antesDe}` : "";
    return this.#pedir(
      `/api/bots/channels/${encodeURIComponent(code)}/messages${consulta}`,
      { sessao },
    );
  }

  /**
   * Uploads a file (or a voice message) to a channel.
   *
   * The body goes raw, with the type in the headers — the same path the chat
   * upload uses, without multipart.
   *
   * @param code Channel code.
   * @param corpo File bytes.
   * @param options File name, MIME type, whether it is a voice message, and session.
   * @returns The message the server created.
   * @throws {ErroDaApi} When the upload fails or the response carries no message.
   */
  async enviarArquivo(
    code: string,
    corpo: Uint8Array,
    {
      nome = "arquivo",
      mime = "application/octet-stream",
      tipo = "arquivo",
      sessao,
    }: { nome?: string; mime?: string; tipo?: "arquivo" | "voz"; sessao?: string } = {},
  ): Promise<Mensagem> {
    const resposta = await this.#fetch(
      `${this.#base}/api/bots/channels/${encodeURIComponent(code)}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: sessao ? `Bearer ${sessao}` : `Bot ${this.#token}`,
          "Content-Type": mime,
          // The server undoes the percent-encoding, so accented names survive intact.
          "X-Vertice-Nome": encodeURIComponent(nome),
          "X-Vertice-Tipo": tipo,
        },
        body: corpo as unknown as BodyInit,
      },
    );
    const texto = await resposta.text();
    const dados = (() => {
      try {
        return JSON.parse(texto) as { mensagem?: Mensagem; erro?: string; codigo?: string };
      } catch {
        return {} as { mensagem?: Mensagem; erro?: string; codigo?: string };
      }
    })();
    if (!resposta.ok || !dados.mensagem)
      throw new ErroDaApi(
        dados.erro ?? `O servidor respondeu ${resposta.status}.`,
        resposta.status,
        dados.codigo ?? null,
      );
    return dados.mensagem;
  }

  /**
   * Deletes one of the bot's own messages (the server refuses anyone else's).
   *
   * @param code Channel code the message belongs to.
   * @param id Message id.
   * @param sessao Session token; when absent, the bot token is used.
   * @throws {ErroDaApi} When the message is not the bot's or is already gone.
   */
  async apagar(code: string, id: string, sessao?: string): Promise<void> {
    await this.#pedir<null>(
      `/api/bots/messages/${encodeURIComponent(id)}?canal=${encodeURIComponent(code)}`,
      { metodo: "DELETE", sessao },
    );
  }

  /**
   * Lists the intents the server granted, for callers that want to check before connecting.
   *
   * @returns The intent names granted to this bot.
   * @throws {ErroDaApi} When discovery fails.
   */
  async intents(): Promise<Intencao[]> {
    return (await this.descobrir()).intents;
  }
}
