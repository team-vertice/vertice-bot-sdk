// The bot as its author sees it: `start`, `on`, `command`, `send`. Everything
// else (token, session, heartbeat, reconnection) stays underneath.
import { ApiError, Http } from "./http.js";
import { Gateway, type GatewayState } from "./gateway.js";
import type {
  TextChannel,
  VoiceChannel,
  BotButton,
  AnnouncedCommand,
  Discovery,
  IceServer,
  Events,
  Intent,
  Message,
  Session,
} from "./types.js";

/** Renews the session slightly before it expires, so it never dies mid-event. */
const RENEW_BEFORE_MS = 120_000;

/** Everything needed to build a {@link Bot}. */
export interface BotOptions {
  /** Bot token (`vtb_…`), copied from the admin panel (Bots tab). */
  token: string;
  /** Server base URL. Default: `http://localhost:8080`. */
  baseUrl?: string;
  /** Intents this process wants; the server refuses whatever the panel did not grant. */
  intents?: Intent[];
  /** Diagnostics: one line per state change. */
  log?: (message: string) => void;
  /**
   * Card buttons (below the name), announced on `identify` and resent when
   * they change.
   */
  buttons?: BotButton[];
}

/** What a command handler receives on every invocation. */
export interface CommandContext {
  /** The message that triggered the command. */
  message: Message;
  /** The channel where the command was typed, with its settings. */
  channel: TextChannel;
  /** `!tocar a.mp3` → `["a.mp3"]` (already split on whitespace). */
  args: string[];
  /** Everything typed after the command name, as-is. */
  rest: string;
  /** Replies in the same channel. */
  reply(text: string): Promise<Message>;
  /** Deletes the triggering message — only works when the bot wrote it. */
  deleteMessage(): Promise<void>;
}

/** A registered command, as kept inside the bot. */
interface RegisteredCommand {
  /** Command name, lowercase and without the prefix. */
  name: string;
  /** Optional summary announced to the client's autocomplete. */
  description?: string;
  /** Channels where it applies; empty = every channel the bot can speak in. */
  channels: string[];
  /** Handler invoked when the command matches. */
  run: (context: CommandContext) => void | Promise<void>;
}

/** Handler signature for one gateway event. */
type Listener<K extends keyof Events> = (
  data: Events[K],
) => void | Promise<void>;

/**
 * A Vértice bot.
 *
 * Create one, register listeners with {@link on} and commands with
 * {@link command}, then call {@link start}. Sessions, heartbeats, `resume` and
 * reconnection are handled internally, so the author only has to react to
 * events.
 *
 * @example
 * ```ts
 * const bot = new Bot({ token: process.env.VERTICE_BOT_TOKEN! });
 *
 * bot.command("ping", { descricao: "responde pong" }, async ({ reply }) => {
 *   await reply("pong");
 * });
 *
 * await bot.start();
 * ```
 */
export class Bot {
  readonly #http: Http;
  readonly #intents: Intent[];
  readonly #log: (message: string) => void;
  readonly #listeners = new Map<string, Set<(data: never) => void>>();
  readonly #commands: RegisteredCommand[] = [];
  #buttons: BotButton[] = [];
  readonly #stateListeners = new Set<(state: GatewayState) => void>();
  #discovery: Discovery | null = null;
  #session: Session | null = null;
  #gateway: Gateway | null = null;
  #lastError: Error | null = null;

  /** @param options Token, base URL and the intents this process wants. */
  constructor(options: BotOptions) {
    this.#http = new Http({ baseUrl: options.baseUrl, token: options.token });
    this.#intents = options.intents ?? ["MESSAGES"];
    this.#buttons = (options.buttons ?? []).map((button) => ({ ...button }));
    this.#log = options.log ?? (() => {});
  }

  /** Identity the server assigned, or `null` before {@link start}. */
  get bot(): Discovery["bot"] | null {
    return this.#discovery?.bot ?? null;
  }

  /** Channels granted to the bot, or `null` before {@link start}. */
  get channels(): Discovery["channels"] | null {
    const discovery = this.#discovery;
    if (!discovery) return null;
    // The English contract calls them `text`/`voice`; the deprecated one calls
    // them `texto`/`voz`. Accept whichever the server sent, so a bot talks to
    // both an old and a new server.
    const channels = (discovery.channels ?? discovery.canais) as
      | {
          text?: TextChannel[];
          voice?: VoiceChannel[];
          texto?: TextChannel[];
          voz?: VoiceChannel[];
        }
      | undefined;
    if (!channels) return null;
    return {
      text: channels.text ?? channels.texto ?? discovery.canais?.texto ?? [],
      voice: channels.voice ?? channels.voz ?? discovery.canais?.voz ?? [],
    };
  }

  /** ICE servers from discovery (the bot's voice uses the same ones). */
  get iceServers(): IceServer[] {
    return this.#discovery?.iceServers ?? [];
  }

  /** Current gateway state, or `"stopped"` before {@link start} and after {@link stop}. */
  get state(): GatewayState | "stopped" {
    return this.#gateway?.state ?? "stopped";
  }

  /**
   * Registers a listener for every gateway state change.
   *
   * Voice uses it to leave the room when the connection drops: `resume` brings
   * the events back, but not the seat in the voice room.
   *
   * @param listener Called with the new state.
   * @returns This bot, for chaining.
   */
  onStateChange(listener: (state: GatewayState) => void): this {
    this.#stateListeners.add(listener);
    return this;
  }

  /** Last connection error, for callers that want to show it in a `/status` command. */
  get lastError(): Error | null {
    return this.#lastError;
  }

  /**
   * Discovers what the bot may do, opens a session and connects the gateway.
   *
   * @returns This bot, once the gateway reports `ready`.
   * @throws {ApiError} When discovery or session creation fails.
   * @throws {Error} When the server refuses the bot.
   */
  async start(): Promise<this> {
    this.#discovery = await this.#http.discover();
    this.#log(
      `connecting as @${this.#discovery.bot.username ?? this.#discovery.bot.usuario} (${(this.#discovery.channels?.text ?? this.#discovery.canais?.texto ?? []).length} text channel(s))`,
    );
    this.#session = await this.#http.openSession();
    this.#gateway = new Gateway({
      url: this.#discovery.gateway.url,
      heartbeatMs: this.#discovery.gateway.heartbeatMs,
      intents: this.#intents,
      commands: this.#announceCommands(),
      buttons: this.#announceButtons(),
      session: () => this.#validSession(),
      onEvent: (t, d) => this.#dispatch(t, d),
      onState: (state, detail) => {
        if (state === "refused") this.#lastError = new Error(detail ?? state);
        this.#log(`gateway: ${state}${detail ? ` (${detail})` : ""}`);
        for (const listener of this.#stateListeners) {
          try {
            listener(state);
          } catch (error) {
            this.#log(`state listener failed: ${error}`);
          }
        }
      },
      log: this.#log,
    });
    await this.#gateway.connect();
    return this;
  }

  /**
   * Returns a session that will not expire while the bot is connected.
   *
   * On reconnect it asks for a new one when the current session is about to
   * expire. Rotating the token or disabling the bot kills the connection for
   * good (4009) — in that case `start` fails on purpose, instead of retrying
   * forever with a dead credential.
   *
   * @returns A session valid for at least {@link RENEW_BEFORE_MS} more.
   */
  async #validSession(): Promise<Session> {
    const current = this.#session;
    if (current && (current.expiresAt ?? current.expiraEm ?? 0) - RENEW_BEFORE_MS > Date.now())
      return current;
    this.#session = await this.#http.openSession();
    return this.#session;
  }

  /**
   * Sends a raw gateway action (voice uses it to join, leave and signal).
   *
   * @param type Action name understood by the server.
   * @param data Action payload.
   * @throws {Error} When `start()` has not been called yet.
   */
  act(type: string, data: Record<string, unknown> = {}): void {
    if (!this.#gateway)
      throw new Error("Call `start()` before acting on the gateway.");
    this.#gateway.act(type, data);
  }

  /** Closes the gateway for good and forgets the session. */
  async stop(): Promise<void> {
    this.#gateway?.close();
    this.#gateway = null;
    this.#session = null;
  }

  /**
   * Subscribes to a gateway event (`message.created`, `voice.joined`, …).
   *
   * @param name Event name.
   * @param listener Handler; it may be async. Failures are logged, never thrown.
   * @returns This bot, for chaining.
   */
  on<K extends keyof Events>(name: K, listener: Listener<K>): this {
    if (!this.#listeners.has(name)) this.#listeners.set(name, new Set());
    this.#listeners.get(name)!.add(listener as (data: never) => void);
    return this;
  }

  /**
   * Removes a listener previously registered with {@link on}.
   *
   * @param name Event name.
   * @param listener The exact handler reference that was registered.
   * @returns This bot, for chaining.
   */
  off<K extends keyof Events>(name: K, listener: Listener<K>): this {
    this.#listeners.get(name)?.delete(listener as (data: never) => void);
    return this;
  }

  /**
   * Fans an event out to its listeners.
   *
   * Listener failures (a sync throw or a rejected promise) are logged and
   * swallowed, so one broken handler cannot stop the others.
   *
   * @param name Event name.
   * @param data Event payload.
   */
  #dispatch<K extends keyof Events>(name: K, data: Events[K]): void {
    if (name === "message.created")
      this.#maybeRunCommand(data as Events["message.created"]);
    for (const listener of this.#listeners.get(name) ?? []) {
      try {
        const result = (listener as (d: Events[K]) => unknown)(data);
        if (result instanceof Promise)
          result.catch((error) => this.#log(`listener failed: ${error}`));
      } catch (error) {
        this.#log(`listener failed: ${error}`);
      }
    }
  }

  // ---- commands (the everyday `!tocar`)

  /**
   * Registers a command.
   *
   * The channel prefix (`!`) belongs to the server: here the name is just
   * `tocar`. Without `channels`, the command works in every channel where the
   * bot may speak. Every registered command is announced to the client's
   * autocomplete, including ones registered after `start()`.
   *
   * `descricao` is the key the server contract expects in the announced
   * command, so it keeps its name.
   *
   * @param name Command name; a leading `!` or `/` is stripped.
   * @param optionsOrFn Either the options object or the handler itself.
   * @param maybeFn Handler, when the second argument carries the options.
   * @returns This bot, for chaining.
   * @throws {Error} When no handler is provided.
   *
   * @example
   * ```ts
   * bot.command("ping", async ({ reply }) => {
   *   await reply("pong");
   * });
   *
   * bot.command("echo", { descricao: "repeats the text" }, async ({ rest, reply }) => {
   *   await reply(rest);
   * });
   * ```
   */
  command(
    name: string,
    optionsOrFn:
      | { description?: string; descricao?: string; channels?: string[] }
      | ((context: CommandContext) => void | Promise<void>),
    maybeFn?: (context: CommandContext) => void | Promise<void>,
  ): this {
    const options = typeof optionsOrFn === "function" ? {} : optionsOrFn;
    const run = typeof optionsOrFn === "function" ? optionsOrFn : maybeFn;
    if (!run) throw new Error(`The command ${name} has nothing to run.`);
    this.#commands.push({
      name: name.replace(/^[!\/]/, "").toLowerCase(),
      ...(options.description ?? options.descricao ? { description: options.description ?? options.descricao } : {}),
      channels: (options.channels ?? []).map((c) => c.toUpperCase()),
      run,
    });
    // Announced here and not only in `start()`: a command registered after
    // connecting must reach the autocomplete too.
    this.#announceCommands();
    return this;
  }

  /**
   * Builds the list announced on `identify`: names and descriptions only, no handlers.
   *
   * It also pushes the list to a live gateway, so a command registered after
   * `start()` appears in the client's autocomplete without reconnecting.
   *
   * @returns The list of commands to announce.
   */
  #announceCommands(): AnnouncedCommand[] {
    const announced = this.#commands.map(({ name, description }) =>
      description ? { name, description } : { name },
    );
    // Already connected: send the new list without reconnecting (the client's
    // autocomplete updates immediately).
    if (this.#gateway?.state === "ready")
      this.#gateway.act("commands", { commands: announced });
    return announced;
  }

  /**
   * Replaces the buttons on the bot's card (below the name, on the voice stage).
   *
   * It takes effect immediately: everyone in the room receives the
   * `peer-updated` with the new list.
   *
   * @param list Buttons in the order they should appear (max. 6).
   * @returns This bot.
   */
  buttons(list: BotButton[]): this {
    this.#buttons = list.map((button) => ({ ...button }));
    this.#announceButtons();
    return this;
  }

  /** The buttons currently announced (copy, in order). */
  get currentButtons(): BotButton[] {
    return this.#buttons.map((button) => ({ ...button }));
  }

  /**
   * Builds the button list announced on `identify` and pushes it to a live
   * gateway, so changing the card does not need a reconnect.
   *
   * @returns The list to announce.
   */
  #announceButtons(): BotButton[] {
    const announced = this.#buttons.map((button) => ({ ...button }));
    if (this.#gateway?.state === "ready")
      this.#gateway.act("buttons", { buttons: announced });
    return announced;
  }

  /** Registered commands, in registration order (handy in a `!help` command). */
  get commands(): { nome: string; descricao?: string }[] {
    return this.#commands.map(({ name, description }) =>
      description ? { nome: name, descricao: description } : { nome: name },
    );
  }

  /**
   * Tries to run a command for a message that just arrived.
   *
   * Prefix handling, channel filtering and "the bot never runs its own
   * commands" all live here.
   *
   * @param message The `message.created` payload that just arrived.
   */
  #maybeRunCommand(message: Events["message.created"]): void {
    const messageText = message.text ?? message.texto;
    const messageRoom = message.room ?? message.sala;
    const messageAuthorIsBot = message.authorIsBot ?? message.autorBot;
    const messageAuthorId = message.authorId ?? message.autorId;
    if (!messageText || !messageRoom) return;
    // The bot does not run its own commands: otherwise `!eco !eco …` would loop.
    if (messageAuthorIsBot && messageAuthorId === this.#discovery?.bot.id) return;
    // `*` is the wildcard: the bot was granted every text channel, including
    // the ones created after the discovery.
    const channels = this.#discovery?.channels?.text ?? this.#discovery?.canais?.texto ?? [];
    const channel =
      channels.find((c) => c.code === messageRoom) ??
      channels.find((c) => c.code === "*");
    if (!channel) return;
    // With the wildcard, `channel.code` is `*`; the room itself comes from the
    // message. Replying (and deleting) must use the room, never the wildcard.
    const room = channel.code === "*" ? messageRoom : channel.code;
    const text = messageText.trim();
    const prefix = channel.prefix ?? channel.prefixo ?? null;
    // Without a channel prefix, the command is simply the first token ("tocar x").
    const withoutPrefix =
      prefix && text.startsWith(prefix) ? text.slice(prefix.length) : text;
    if (prefix && !text.startsWith(prefix)) return;
    const [first = "", ...args] = withoutPrefix.split(/\s+/);
    const name = first.toLowerCase();
    const command = this.#commands.find(
      (c) =>
        c.name === name &&
        (c.channels.length === 0 || c.channels.includes(room)),
    );
    if (!command) return;
    const context: CommandContext = {
      message,
      // Effective channel: `channel.code` is always a real room code, even when
      // the grant came from the wildcard.
      channel: { ...channel, code: room },
      args,
      rest: withoutPrefix.slice(first.length).trim(),
      reply: (answer) => this.send(room, answer),
      deleteMessage: () =>
        this.#http.delete(room, message.id, this.#session?.sessao),
    };
    Promise.resolve(command.run(context)).catch((error: Error) =>
      this.#log(`command ${command.name} failed: ${error.message}`),
    );
  }

  // ---- messages

  /**
   * Sends a text message.
   *
   * It goes over HTTP on purpose: the response carries the created item (id,
   * timestamp), and the gateway delivers `message.created` to everyone anyway.
   *
   * @param channel Channel code (case-insensitive; uppercased before sending).
   * @param text Message content.
   * @returns The message the server created.
   * @throws {ApiError} When the bot cannot post in the channel.
   */
  send(channel: string, text: string): Promise<Message> {
    return this.#http.send(channel.toUpperCase(), text, this.#session?.sessao);
  }

  /**
   * Sends audio as a **voice message** — the item the client renders as a
   * "voice message" and plays inline.
   *
   * @param channel Channel code.
   * @param audio The audio bytes (WAV by default; see `toneWav`).
   * @param options File name and MIME type; defaults to `recado.wav` / `audio/wav`.
   * @returns The message the server created.
   * @throws {ApiError} When the upload fails.
   */
  sendVoice(
    channel: string,
    audio: Uint8Array,
    options: { name?: string; mime?: string } = {},
  ): Promise<Message> {
    return this.#http.sendFile(channel.toUpperCase(), audio, {
      name: options.name ?? "recado.wav",
      mime: options.mime ?? "audio/wav",
      kind: "voz",
      session: this.#session?.sessao,
    });
  }

  /**
   * Sends any other file (image, PDF, audio as a regular attachment).
   *
   * @param channel Channel code.
   * @param content File bytes.
   * @param options File name and MIME type; defaults to `arquivo` /
   * `application/octet-stream`.
   * @returns The message the server created.
   * @throws {ApiError} When the upload fails.
   */
  sendFile(
    channel: string,
    content: Uint8Array,
    options: { name?: string; mime?: string } = {},
  ): Promise<Message> {
    return this.#http.sendFile(channel.toUpperCase(), content, {
      name: options.name ?? "arquivo",
      mime: options.mime ?? "application/octet-stream",
      kind: "arquivo",
      session: this.#session?.sessao,
    });
  }

  /**
   * Reads a page of history (100 items; `before` pages backwards).
   *
   * @param channel Channel code.
   * @param before Timestamp cursor: returns messages older than this one.
   * @returns The page, plus `temMais` telling whether another page exists.
   * @throws {ApiError} When the bot cannot read the channel.
   */
  history(channel: string, before?: number) {
    return this.#http.history(channel.toUpperCase(), {
      ...(before ? { before } : {}),
      session: this.#session?.sessao,
    });
  }

  /**
   * Deletes a message the bot wrote.
   *
   * @param channel Channel code.
   * @param id Message id.
   * @throws {ApiError} When the message is not the bot's or is already gone.
   */
  delete(channel: string, id: string): Promise<void> {
    return this.#http.delete(channel.toUpperCase(), id, this.#session?.sessao);
  }

  /**
   * Re-runs only the discovery step (e.g. after changing channels in the panel).
   *
   * @returns The fresh discovery document.
   * @throws {ApiError} When the token is rejected.
   */
  async reload(): Promise<Discovery> {
    this.#discovery = await this.#http.discover();
    return this.#discovery;
  }
}

export { ApiError };
