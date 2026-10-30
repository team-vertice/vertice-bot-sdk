// Types of the Vértice contract (server/bots/README.md, version 2026-10).
// They are the boundary: if the server changes a field, it changes here too.
//
// Field names that come from the server JSON (for example `nome`, `sala`,
// `autor`, `texto`) are kept exactly as the server sends them: they are part of
// the wire contract, not of this SDK. Everything else is named in English.

/** Contract version this SDK implements. */
export const CONTRACT = "2026-10";

/** Gateway event families a bot may subscribe to. */
export type Intent = "MESSAGES" | "MEMBERS" | "ROOMS" | "PRESENCE";

/** A text channel as the server grants it to this bot. */
export interface TextChannel {
  /** Stable channel code used in every API call (for example `"MURAL"`). */
  code: string;
  /** Name people see ("Música"); falls back to `code` if the room is gone. */
  name?: string;
  /** @deprecated Old contract name; still accepted and sent. */
  nome?: string;
  /** Whether the bot may read what is posted here. */
  listen?: boolean;
  /** @deprecated Old contract name; still accepted and sent. */
  escutar?: boolean;
  /** Whether the bot may post here. */
  speak?: boolean;
  /** @deprecated Old contract name; still accepted and sent. */
  falar?: boolean;
  /** Command prefix of the channel; `null` = the bot receives everything it can hear. */
  prefix?: string | null;
  /** @deprecated Old contract name; still accepted and sent. */
  prefixo?: string | null;
}

/** A voice channel the bot is allowed to join. */
export interface VoiceChannel {
  code: string;
  name?: string;
  /** @deprecated Old contract name. */
  nome?: string;
}

/** STUN/TURN server handed to the WebRTC peer connection. */
export interface IceServer {
  /** One URL or a list of them (`stun:`, `turn:`). */
  urls: string | string[];
  username?: string;
  credential?: string;
}

/** Rate limits the server enforces for this bot. */
export interface Limits {
  /** Messages per minute. */
  messagesPerMinute?: number;
  /** @deprecated Old contract name. */
  mensagensPorMinuto?: number;
  /** `identify` attempts per minute. */
  identifyPerMinute?: number;
  /** @deprecated Old contract name. */
  identifyPorMinuto?: number;
  /** Session lifetime in seconds. */
  sessionSeconds?: number;
  /** @deprecated Old contract name. */
  sessaoSegundos?: number;
}

/** Response of `GET /api/bots/gateway`: everything this bot is allowed to do. */
export interface Discovery {
  /** Contract version the server speaks; compare it with `CONTRACT`. */
  contract?: string;
  /** @deprecated Old contract name. */
  contrato?: string;
  /** The identity the server assigned to the bot. */
  bot: { id: string; username?: string; displayName?: string; usuario?: string; exibicao?: string };
  /** Where to connect and how often to send heartbeats. */
  gateway: { version?: number; versao?: number; url: string; heartbeatMs: number };
  /** Channels the panel granted, split by kind. */
  channels?: { text: TextChannel[]; voice: VoiceChannel[] };
  /** @deprecated Old contract name. */
  canais?: { texto: TextChannel[]; voz: VoiceChannel[] };
  /** Event families the panel granted. */
  intents: Intent[];
  /** ICE servers to use for voice. */
  iceServers: IceServer[];
  /** Effective rate limits. */
  limits?: Limits;
  /** @deprecated Old contract name. */
  limites?: Limits;
}

/** Response of `POST /api/bots/session`: a short-lived gateway credential. */
export interface Session {
  /** The session token, sent on `identify` and on message requests. */
  session?: string;
  /** @deprecated Old contract name. */
  sessao?: string;
  /** Expiry as a Unix timestamp in milliseconds. */
  expiresAt?: number;
  /** @deprecated Old contract name. */
  expiraEm?: number;
  /** Gateway endpoint and cadence to use with this session. */
  gateway: { version?: number; versao?: number; url: string; heartbeatMs: number };
}

/** A file attached to a message. */
export interface MessageAttachment {
  /** Original file name, as uploaded. */
  name?: string;
  /** @deprecated Old contract name. */
  nome?: string;
  /** MIME type. */
  mime: string;
  /** Size in bytes. */
  size?: number;
  /** @deprecated Old contract name. */
  tamanho?: number;
  /** Absolute URL to download the file. */
  url: string;
}

/** Link preview the server resolved for a message. */
export interface LinkPreview {
  /** URL the preview was built from. */
  url: string;
  /** Page title, when the server could read one. */
  title?: string | null;
  /** @deprecated Old contract name. */
  titulo?: string | null;
  /** Page description, when available. */
  description?: string | null;
  /** @deprecated Old contract name. */
  descricao?: string | null;
  /** Preview image URL, when available. */
  image?: string | null;
  /** @deprecated Old contract name. */
  imagem?: string | null;
  /** Site name (host) shown next to the preview. */
  site: string;
}

/** Voice room someone is in, as reported by the server. */
export interface VoiceRoom {
  code: string;
  name?: string;
  /** @deprecated Old contract name. */
  nome?: string;
}

/** A message, as delivered by `message.created` and returned by the send routes. */
export interface Message {
  /** Message id, unique inside the channel. */
  id: string;
  /** Code of the channel the message belongs to. */
  room?: string;
  /** @deprecated Old contract name. */
  sala?: string;
  /** Display name of the author. */
  author?: string;
  /** @deprecated Old contract name. */
  autor?: string;
  /** Author id, used to tell the bot's own messages apart. */
  authorId?: string | null;
  /** @deprecated Old contract name. */
  autorId?: string | null;
  /** `true` when the author is a bot — this one included. */
  authorIsBot?: boolean;
  /** @deprecated Old contract name. */
  autorBot?: boolean;
  /**
   * Voice room the author was in when the message was sent (`null` = not in
   * voice). Only on `message.created`/`mention` — it is a snapshot, so it is
   * absent from the history.
   */
  authorVoice?: VoiceRoom | null;
  /** @deprecated Old contract name. */
  autorVoz?: VoiceRoom | null;
  /** Kind of payload the message carries. */
  kind?: "texto" | "arquivo" | "voz";
  /** @deprecated Old contract name. */
  tipo?: "texto" | "arquivo" | "voz";
  /** Text content; `null` for attachments without a caption. */
  text?: string | null;
  /** @deprecated Old contract name. */
  texto?: string | null;
  /** Creation time as a Unix timestamp in milliseconds. */
  createdAt?: number;
  /** @deprecated Old contract name. */
  criadaEm?: number;
  /** When the message was pinned, if it was. */
  pinnedAt?: number | null;
  /** @deprecated Old contract name. */
  fixadaEm?: number | null;
  /** Who pinned the message. */
  pinnedBy?: string | null;
  /** @deprecated Old contract name. */
  fixadaPor?: string | null;
  /** Attachment, when `kind` is `arquivo` or `voz`. */
  attachment?: MessageAttachment | null;
  /** @deprecated Old contract name. */
  arquivo?: MessageAttachment | null;
  /** Resolved link preview, when the message contains a link. */
  preview?: LinkPreview | null;
  /** @deprecated Old contract name. */
  previa?: LinkPreview | null;
}

/**
 * The payload of `voice.signal` — the raw WebRTC `signal`, untranslated.
 *
 * The SDP travels under two names because both sides of the protocol already
 * existed: `sdp` is the bot contract's name (server/bots/README.md) and
 * `description.sdp` is what the browser client reads
 * (`client/src/types/signaling.ts`). Senders fill in both; receivers accept
 * either one.
 */
export interface VoiceSignal {
  /** `"offer"`, `"answer"` or `"candidate"`. */
  type?: string;
  /** Session description, in the bot contract's name. */
  sdp?: string;
  /** Session description, in the browser client's shape. */
  description?: { type?: string; sdp?: string };
  /** ICE candidate, when `type` is `"candidate"`. */
  candidate?: unknown;
  [key: string]: unknown;
}

/** CSS of a button: object (`{ color: "#fff" }`) or string (`"color:#fff"`). */
export type ButtonStyles = Record<string, string> | string;

/** What a click triggers and how the button is drawn. */
export interface ButtonAction {
  /** What arrives in `interaction.created` when the button is used. */
  action: string;
  /** Short label (title/aria-label and the text next to the icon). */
  actionText?: string;
  /** Inline SVG, e.g. `<svg viewBox="0 0 24 24"><path d="…"/></svg>`. */
  Icone?: string;
  styles?: ButtonStyles;
}

/** Icon button: it shows up on the bottom row of the card and fires on click. */
export interface IconButton extends ButtonAction {
  Icone: string;
}

/**
 * Text item: the card shows `text` and the popup repeats it, swapping every
 * `[key]` for the button of that key (`actions[key]`).
 *
 * ```ts
 * { texto: "pedido [abrir] e mais [fechar]", actions: { abrir: { action: "pedir" } } }
 * ```
 */
export interface TextButton {
  texto: string;
  actions: Record<string, ButtonAction>;
  /**
   * Icon that **replaces** the text on the card (the popup keeps the text).
   * It may come alone, with `label`, or both independently.
   */
  Icone?: string;
  /** Short label on the card, in place of the text (with or without an icon). */
  label?: string;
}

/** Button the bot puts on its own card (below the name). */
export type BotButton = IconButton | TextButton;

/** A command announced on `identify`, used by the client's autocomplete. */
export interface AnnouncedCommand {
  /** Command name, without the channel prefix (e.g. `"tocar"`). */
  name: string;
  /** Short, human-readable summary shown next to the suggestion. */
  description?: string;
}

/** Someone else in the voice room. */
export interface VoicePeer {
  /** Peer id inside the room. */
  id: string;
  /** Display name. */
  nome: string;
  /** `true` when the peer is a bot. */
  bot?: boolean;
}

/** Events dispatched by the gateway (op 0), keyed by event name, with the shape of their `d`. */
export interface Events {
  /** Sent once per connection, right after `identify` (or `resume`) succeeds. */
  ready: {
    /** The bot's identity on the server. */
    bot: { id: string; usuario: string; exibicao: string };
    /** Text channels with full settings; voice channels as bare codes. */
    canais: { texto: TextChannel[]; voz: string[] };
    /** Event families the server accepted. */
    intents: Intent[];
    /** Channels where the read subscription took effect (they exist and grant access). */
    ouvindo: string[];
    /** Commands this process announced, for the client's autocomplete. */
    comandos: AnnouncedCommand[];
    /** ICE servers to use for voice. */
    iceServers: IceServer[];
    /** Id of the session this connection is using. */
    sessao: string;
  };
  /** A message was posted in a channel the bot listens to. */
  "message.created": Message;
  /**
   * Someone called the bot with `@login`/`@display`.
   *
   * Arrives even in channels with a prefix (where `message.created` would not)
   * and, in channels without a prefix, alongside it.
   */
  mention: Message;
  /** A message was deleted; `sala` is the channel code it belonged to. */
  "message.deleted": { id: string; sala: string };
  /** An operation failed; `codigo` tells channel errors from voice errors. */
  error: { codigo: string; mensagem: string };
  /** The bot is now in the voice room. */
  "voice.joined": {
    /** Channel code. */
    code: string;
    /** Channel name. */
    nome: string;
    /** The bot's id in the room: it settles the crossed offer (glare). */
    eu: string;
    /** Peers already in the room. */
    peers: VoicePeer[];
  };
  /** Another peer joined the voice room. */
  "voice.peer.joined": VoicePeer;
  /** Another peer left the voice room. */
  "voice.peer.left": { id: string };
  /**
   * The bot left the room. `pedido` = the bot asked to leave; `acesso` = the
   * server removed it because the room left the voice channel list of the token
   * (edited in the panel).
   */
  "voice.left": { code: string; motivo: "pedido" | "acesso" };
  /**
   * Someone clicked a button on the bot's card. `action` is the one from the
   * button; `autorVoz` tells where the clicker is in voice (the same snapshot
   * as `message.created`).
   */
  "interaction.created": {
    id: string;
    sala: string | null;
    action: string;
    actionText: string | null;
    texto: string | null;
    autor: string | null;
    autorId: string | null;
    autorVoz: { code: string; nome: string } | null;
  };
  /** WebRTC signaling addressed to this bot by peer `de`. */
  "voice.signal": { de: string; signal: VoiceSignal };
}
