export declare const CONTRATO = "2026-10";
export type Intencao = "MESSAGES" | "MEMBERS" | "ROOMS" | "PRESENCE";
export interface CanalDeTexto {
    code: string;
    /** Nome que as pessoas veem ("Música"); cai no `code` se a sala sumiu. */
    nome: string;
    escutar: boolean;
    falar: boolean;
    /** Prefixo de comando do canal; `null` = o bot recebe tudo o que pode ouvir. */
    prefixo: string | null;
}
export interface CanalDeVoz {
    code: string;
    nome: string;
}
export interface ServidorIce {
    urls: string | string[];
    username?: string;
    credential?: string;
}
export interface Limites {
    mensagensPorMinuto: number;
    identifyPorMinuto: number;
    sessaoSegundos: number;
}
/** `GET /api/bots/gateway` */
export interface Descoberta {
    contrato: string;
    bot: {
        id: string;
        usuario: string;
        exibicao: string;
    };
    gateway: {
        versao: number;
        url: string;
        heartbeatMs: number;
    };
    canais: {
        texto: CanalDeTexto[];
        voz: CanalDeVoz[];
    };
    intents: Intencao[];
    iceServers: ServidorIce[];
    limites: Limites;
}
/** `POST /api/bots/session` */
export interface Sessao {
    sessao: string;
    expiraEm: number;
    gateway: {
        versao: number;
        url: string;
        heartbeatMs: number;
    };
}
export interface AnexoDaMensagem {
    nome: string;
    mime: string;
    tamanho: number;
    url: string;
}
export interface PreviaDeLink {
    url: string;
    titulo: string | null;
    descricao: string | null;
    imagem: string | null;
    site: string;
}
export interface Mensagem {
    id: string;
    sala?: string;
    autor: string;
    autorId?: string | null;
    /** `true` quando quem escreveu é um bot — inclusive este. */
    autorBot: boolean;
    tipo?: "texto" | "arquivo" | "voz";
    texto: string | null;
    criadaEm: number;
    fixadaEm?: number | null;
    fixadaPor?: string | null;
    arquivo?: AnexoDaMensagem | null;
    previa?: PreviaDeLink | null;
}
/**
 * O que chega em `voice.signal` — o `signal` do WebRTC, sem tradução.
 *
 * O SDP viaja em dois nomes porque os dois lados do protocolo já existiam:
 * `sdp` é o do contrato do bot (server/bots/README.md) e `description.sdp` é o
 * que o cliente do navegador lê (`client/src/types/signaling.ts`). Quem manda
 * preenche os dois; quem recebe aceita qualquer um.
 */
export interface SinalDeVoz {
    type?: string;
    sdp?: string;
    description?: {
        type?: string;
        sdp?: string;
    };
    candidate?: unknown;
    [chave: string]: unknown;
}
/** Comando anunciado no `identify`: o cliente usa isso no autocompletar. */
export interface ComandoAnunciado {
    nome: string;
    descricao?: string;
}
export interface PeerDaVoz {
    id: string;
    nome: string;
    bot?: boolean;
}
/** Eventos despachados (op 0) e seus campos `d`. */
export interface Eventos {
    ready: {
        bot: {
            id: string;
            usuario: string;
            exibicao: string;
        };
        canais: {
            texto: CanalDeTexto[];
            voz: string[];
        };
        intents: Intencao[];
        /** Canais em que a inscrição de leitura valeu (os que existem e dão acesso). */
        ouvindo: string[];
        /** O que este processo anunciou para o autocompletar do cliente. */
        comandos: ComandoAnunciado[];
        iceServers: ServidorIce[];
        sessao: string;
    };
    "message.created": Mensagem;
    /**
     * Chamaram o bot com `@login`/`@exibição`. Chega mesmo em canal com prefixo
     * (onde `message.created` não viria) e, em canal sem prefixo, junto com ele.
     */
    mention: Mensagem;
    "message.deleted": {
        id: string;
        sala: string;
    };
    error: {
        codigo: string;
        mensagem: string;
    };
    "voice.joined": {
        code: string;
        nome: string;
        /** O id do bot na sala: resolve a oferta cruzada (glare). */
        eu: string;
        peers: PeerDaVoz[];
    };
    "voice.peer.joined": PeerDaVoz;
    "voice.peer.left": {
        id: string;
    };
    "voice.left": {
        code: string;
        motivo: string;
    };
    "voice.signal": {
        de: string;
        signal: SinalDeVoz;
    };
}
//# sourceMappingURL=tipos.d.ts.map