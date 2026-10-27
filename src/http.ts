// Bot HTTP layer: discovery, session and the message routes. Dependency-free:
// `fetch` is global on Node 22+.
import type { Discovery, Intent, Message, Session } from "./types.js";

/**
 * Error thrown for every non-2xx response from the bot API.
 *
 * It carries the HTTP status and, when the server sends one, the machine-readable
 * `codigo` (e.g. `"canal"`, `"voz"`), so callers can react to the cause instead
 * of parsing the message.
 */
export class ApiError extends Error {
  /**
   * @param message Human-readable message taken from the server payload.
   * @param status HTTP status code of the failed response.
   * @param codigo Server error code, when the payload provided one.
   */
  constructor(
    message: string,
    readonly status: number,
    readonly codigo: string | null = null,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Credentials and transport used by every {@link Http} call. */
export interface HttpOptions {
  /** Server base URL, e.g. `https://vertice.example` (default: `http://localhost:8080`). */
  baseUrl?: string;
  /** Bot token (`vtb_…`), copied from the admin panel. */
  token: string;
  /** Injectable for tests; defaults to the global `fetch`. */
  fetch?: typeof fetch;
}

/** Trailing slashes, removed so every path can safely start with `/`. */
const TRAILING_SLASH = /\/+$/;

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
  constructor({
    baseUrl = "http://localhost:8080",
    token,
    fetch: doFetch,
  }: HttpOptions) {
    if (!token)
      throw new Error("Missing bot token (the `vtb_…` from the panel).");
    this.#base = baseUrl.replace(TRAILING_SLASH, "");
    this.#token = token;
    this.#fetch = doFetch ?? globalThis.fetch;
  }

  /**
   * Performs a JSON request and unwraps the response.
   *
   * @typeParam T Expected shape of the response body.
   * @param path Path relative to the base URL (e.g. `/api/bots/gateway`).
   * @param options HTTP method, session token and JSON body.
   * @returns The parsed body, or `null` when the server sent no content.
   * @throws {ApiError} When the response status is not 2xx.
   */
  async #request<T>(
    path: string,
    {
      method = "GET",
      session,
      body,
    }: { method?: string; session?: string; body?: unknown } = {},
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      // The bot token always works; the session only once one is in hand.
      Authorization: session ? `Bearer ${session}` : `Bot ${this.#token}`,
    };
    let payload: string | undefined;
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const response = await this.#fetch(this.#base + path, {
      method,
      headers,
      body: payload,
    });
    const text = await response.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!response.ok) {
      const error = (data ?? {}) as { erro?: string; codigo?: string };
      throw new ApiError(
        error.erro ?? `The server answered ${response.status}.`,
        response.status,
        error.codigo ?? null,
      );
    }
    return data as T;
  }

  /**
   * Fetches the discovery document: what this bot may do, as configured in the panel.
   *
   * @returns Channels, intents, ICE servers and rate limits granted to the bot.
   * @throws {ApiError} When the token is rejected.
   */
  discover(): Promise<Discovery> {
    return this.#request<Discovery>("/api/bots/gateway");
  }

  /**
   * Exchanges the bot token for a short-lived session (15 minutes).
   *
   * The SDK renews it on its own shortly before it expires.
   *
   * @returns The new session and its expiry.
   * @throws {ApiError} When the token is invalid or the bot is disabled.
   */
  openSession(): Promise<Session> {
    return this.#request<Session>("/api/bots/session", { method: "POST" });
  }

  /**
   * Posts a text message over HTTP (the gateway can do the same over WebSocket).
   *
   * @param code Channel code.
   * @param text Message content.
   * @param session Session token; when absent, the bot token is used.
   * @returns The message the server created (id, timestamp, …).
   * @throws {ApiError} When the channel does not exist or the bot cannot post.
   */
  async send(code: string, text: string, session?: string): Promise<Message> {
    const response = await this.#request<{ mensagem: Message }>(
      `/api/bots/channels/${encodeURIComponent(code)}/messages`,
      { method: "POST", session, body: { content: text } },
    );
    return response.mensagem;
  }

  /**
   * Reads one page of channel history (up to 100 messages).
   *
   * @param code Channel code.
   * @param options `before` to page backwards; `session` to authenticate with a session.
   * @returns The page, plus `temMais` telling whether another page exists.
   * @throws {ApiError} When the bot cannot read the channel.
   */
  history(
    code: string,
    { before, session }: { before?: number; session?: string } = {},
  ): Promise<{ sala: string; mensagens: Message[]; temMais: boolean }> {
    const query = before ? `?antesDe=${before}` : "";
    return this.#request(
      `/api/bots/channels/${encodeURIComponent(code)}/messages${query}`,
      { session },
    );
  }

  /**
   * Uploads a file (or a voice message) to a channel.
   *
   * The body goes raw, with the type in the headers — the same path the chat
   * upload uses, without multipart.
   *
   * @param code Channel code.
   * @param body File bytes.
   * @param options File name, MIME type, whether it is a voice message, and session.
   * @returns The message the server created.
   * @throws {ApiError} When the upload fails or the response carries no message.
   */
  async sendFile(
    code: string,
    body: Uint8Array,
    {
      name = "file",
      mime = "application/octet-stream",
      kind = "arquivo",
      session,
    }: {
      name?: string;
      mime?: string;
      kind?: "arquivo" | "voz";
      session?: string;
    } = {},
  ): Promise<Message> {
    const response = await this.#fetch(
      `${this.#base}/api/bots/channels/${encodeURIComponent(code)}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: session ? `Bearer ${session}` : `Bot ${this.#token}`,
          "Content-Type": mime,
          // The server undoes the percent-encoding, so accented names survive intact.
          "X-Vertice-Nome": encodeURIComponent(name),
          "X-Vertice-Tipo": kind,
        },
        body: body as unknown as BodyInit,
      },
    );
    const text = await response.text();
    const data = (() => {
      try {
        return JSON.parse(text) as {
          mensagem?: Message;
          erro?: string;
          codigo?: string;
        };
      } catch {
        return {} as { mensagem?: Message; erro?: string; codigo?: string };
      }
    })();
    if (!response.ok || !data.mensagem)
      throw new ApiError(
        data.erro ?? `The server answered ${response.status}.`,
        response.status,
        data.codigo ?? null,
      );
    return data.mensagem;
  }

  /**
   * Deletes one of the bot's own messages (the server refuses anyone else's).
   *
   * @param code Channel code the message belongs to.
   * @param id Message id.
   * @param session Session token; when absent, the bot token is used.
   * @throws {ApiError} When the message is not the bot's or is already gone.
   */
  async delete(code: string, id: string, session?: string): Promise<void> {
    await this.#request<null>(
      `/api/bots/messages/${encodeURIComponent(id)}?canal=${encodeURIComponent(code)}`,
      { method: "DELETE", session },
    );
  }

  /**
   * Lists the intents the server granted, for callers that want to check before connecting.
   *
   * @returns The intent names granted to this bot.
   * @throws {ApiError} When discovery fails.
   */
  async intents(): Promise<Intent[]> {
    return (await this.discover()).intents;
  }
}
