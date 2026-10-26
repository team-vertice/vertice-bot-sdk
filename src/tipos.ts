// Types of the Vértice contract (server/bots/README.md, version 2026-10).
// They are the boundary: if the server changes a field, it changes here too.

/** Contract version this SDK implements. */
export const CONTRATO = "2026-10";

/** Gateway event families a bot may subscribe to. */
export type Intencao = "MESSAGES" | "MEMBERS" | "ROOMS" | "PRESENCE";

/** A text channel as the server grants it to this bot. */
export interface CanalDeTexto {
  /** Stable channel code used in every API call (for example `"MURAL"`). */
  code: string;
  /** Name people see ("Música"); falls back to `code` if the room is gone. */
  nome: string;
  /** Whether the bot may read what is posted here. */
  escutar: boolean;
  /** Whether the bot may post here. */
  falar: boolean;
  /** Command prefix of the channel; `null` = the bot receives everything it can hear. */
  prefixo: string | null;
}

/** A voice channel the bot is allowed to join. */
export interface CanalDeVoz {
  code: string;
  nome: string;
}

/** STUN/TURN server handed to the WebRTC peer connection. */
export interface ServidorIce {
  /** One URL or a list of them (`stun:`, `turn:`). */
  urls: string | string[];
  username?: string;
  credential?: string;
}

/** Rate limits the server enforces for this bot. */
export interface Limites {
  /** Messages per minute. */
  mensagensPorMinuto: number;
  /** `identify` attempts per minute. */
  identifyPorMinuto: number;
  /** Session lifetime in seconds. */
  sessaoSegundos: number;
}

/** Response of `GET /api/bots/gateway`: everything this bot is allowed to do. */
export interface Descoberta {
  /** Contract version the server speaks; compare it with `CONTRATO`. */
  contrato: string;
  /** The identity the server assigned to the bot. */
  bot: { id: string; usuario: string; exibicao: string };
  /** Where to connect and how often to send heartbeats. */
  gateway: { versao: number; url: string; heartbeatMs: number };
  /** Channels the panel granted, split by kind. */
  canais: { texto: CanalDeTexto[]; voz: CanalDeVoz[] };
  /** Event families the panel granted. */
  intents: Intencao[];
  /** ICE servers to use for voice. */
  iceServers: ServidorIce[];
  /** Effective rate limits. */
  limites: Limites;
}

/** Response of `POST /api/bots/session`: a short-lived gateway credential. */
export interface Sessao {
  /** The session token, sent on `identify` and on message requests. */
  sessao: string;
  /** Expiry as a Unix timestamp in milliseconds. */
  expiraEm: number;
  /** Gateway endpoint and cadence to use with this session. */
  gateway: { versao: number; url: string; heartbeatMs: number };
}

/** A file attached to a message. */
export interface AnexoDaMensagem {
  /** Original file name, as uploaded. */
  nome: string;
  /** MIME type. */
  mime: string;
  /** Size in bytes. */
  tamanho: number;
  /** Absolute URL to download the file. */
  url: string;
}

/** Link preview the server resolved for a message. */
export interface PreviaDeLink {
  /** URL the preview was built from. */
  url: string;
  /** Page title, when the server could read one. */
  titulo: string | null;
  /** Page description, when available. */
  descricao: string | null;
  /** Preview image URL, when available. */
  imagem: string | null;
  /** Site name (host) shown next to the preview. */
  site: string;
}

/** Voice room someone is in, as reported by the server. */
export interface SalaDeVoz {
  code: string;
  nome: string;
}

/** A message, as delivered by `message.created` and returned by the send routes. */
export interface Mensagem {
  /** Message id, unique inside the channel. */
  id: string;
  /** Code of the channel the message belongs to. */
  sala?: string;
  /** Display name of the author. */
  autor: string;
  /** Author id, used to tell the bot's own messages apart. */
  autorId?: string | null;
  /** `true` when the author is a bot — this one included. */
  autorBot: boolean;
  /**
   * Voice room the author was in when the message was sent (`null` = not in
   * voice). Only on `message.created`/`mention` — it is a snapshot, so it is
   * absent from the history.
   */
  autorVoz?: SalaDeVoz | null;
  /** Kind of payload the message carries. */
  tipo?: "texto" | "arquivo" | "voz";
  /** Text content; `null` for attachments without a caption. */
  texto: string | null;
  /** Creation time as a Unix timestamp in milliseconds. */
  criadaEm: number;
  /** When the message was pinned, if it was. */
  fixadaEm?: number | null;
  /** Who pinned the message. */
  fixadaPor?: string | null;
  /** Attachment, when `tipo` is `arquivo` or `voz`. */
  arquivo?: AnexoDaMensagem | null;
  /** Resolved link preview, when the message contains a link. */
  previa?: PreviaDeLink | null;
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
export interface SinalDeVoz {
  /** `"offer"`, `"answer"` or `"candidate"`. */
  type?: string;
  /** Session description, in the bot contract's name. */
  sdp?: string;
  /** Session description, in the browser client's shape. */
  description?: { type?: string; sdp?: string };
  /** ICE candidate, when `type` is `"candidate"`. */
  candidate?: unknown;
  [chave: string]: unknown;
}

/** A command announced on `identify`, used by the client's autocomplete. */
/** CSS de um botão: objeto (`{ color: "#fff" }`) ou string (`"color:#fff"`). */
export type EstilosDeBotao = Record<string, string> | string;

/** O que um clique dispara e como o botão se desenha. */
export interface AcaoDeBotao {
  /** O que chega em `interaction.created` quando o botão é usado. */
  action: string;
  /** Rótulo curto (title/aria-label e o texto ao lado do ícone). */
  actionText?: string;
  /** SVG inline, ex.: `<svg viewBox="0 0 24 24"><path d="…"/></svg>`. */
  Icone?: string;
  styles?: EstilosDeBotao;
}

/** Botão de ícone: aparece na linha da base do card e dispara no clique. */
export interface BotaoDeIcone extends AcaoDeBotao {
  Icone: string;
}

/**
 * Item de texto: o card mostra `texto` e o popup o repete trocando cada
 * `[chave]` pelo botão daquela chave (`actions[chave]`).
 *
 * ```ts
 * { texto: "pedido [abrir] e mais [fechar]", actions: { abrir: { action: "pedir" } } }
 * ```
 */
export interface BotaoDeTexto {
  texto: string;
  actions: Record<string, AcaoDeBotao>;
  /**
   * Ícone que **substitui** o texto no card (o popup continua com o texto).
   * Pode vir sozinho, com `label`, ou os dois independentes.
   */
  Icone?: string;
  /** Rótulo curto no card, no lugar do texto (com ou sem ícone). */
  label?: string;
}

/** Botão que o bot põe no próprio card (abaixo do nome). */
export type BotaoDeBot = BotaoDeIcone | BotaoDeTexto;

export interface ComandoAnunciado {
  /** Command name, without the channel prefix (e.g. `"tocar"`). */
  nome: string;
  /** Short, human-readable summary shown next to the suggestion. */
  descricao?: string;
}

/** Someone else in the voice room. */
export interface PeerDaVoz {
  /** Peer id inside the room. */
  id: string;
  /** Display name. */
  nome: string;
  /** `true` when the peer is a bot. */
  bot?: boolean;
}

/** Events dispatched by the gateway (op 0), keyed by event name, with the shape of their `d`. */
export interface Eventos {
  /** Sent once per connection, right after `identify` (or `resume`) succeeds. */
  ready: {
    /** The bot's identity on the server. */
    bot: { id: string; usuario: string; exibicao: string };
    /** Text channels with full settings; voice channels as bare codes. */
    canais: { texto: CanalDeTexto[]; voz: string[] };
    /** Event families the server accepted. */
    intents: Intencao[];
    /** Channels where the read subscription took effect (they exist and grant access). */
    ouvindo: string[];
    /** Commands this process announced, for the client's autocomplete. */
    comandos: ComandoAnunciado[];
    /** ICE servers to use for voice. */
    iceServers: ServidorIce[];
    /** Id of the session this connection is using. */
    sessao: string;
  };
  /** A message was posted in a channel the bot listens to. */
  "message.created": Mensagem;
  /**
   * Someone called the bot with `@login`/`@display`.
   *
   * Arrives even in channels with a prefix (where `message.created` would not)
   * and, in channels without a prefix, alongside it.
   */
  mention: Mensagem;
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
    peers: PeerDaVoz[];
  };
  /** Another peer joined the voice room. */
  "voice.peer.joined": PeerDaVoz;
  /** Another peer left the voice room. */
  "voice.peer.left": { id: string };
  /** The bot left (or was removed from) the voice room. */
  /**
   * Saiu da sala. `pedido` = o bot pediu; `acesso` = o servidor o tirou porque a
   * sala saiu da lista de canais de voz do token (editada no painel).
   */
  "voice.left": { code: string; motivo: "pedido" | "acesso" };
  /**
   * Alguém clicou num botão do card do bot. `action` é a que veio no botão;
   * `autorVoz` diz onde quem clicou está na voz (o mesmo retrato de
   * `message.created`).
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
  "voice.signal": { de: string; signal: SinalDeVoz };
}
