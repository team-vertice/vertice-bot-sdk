import type { Bot } from "./cliente.js";
import type { ServidorIce } from "./tipos.js";
/** O mínimo que a voz precisa do WebRTC — trocável em teste. */
export interface TransporteDeVoz {
    criarConexao(opcoes: {
        iceServers: ServidorIce[];
    }): ConexaoDeVoz;
    criarFonteDeAudio(): FonteDeAudio;
    fechar(): void;
}
/** O pedaço de RTCPeerConnection que a malha usa. */
export interface ConexaoDeVoz {
    signalingState: string;
    localDescription: {
        type: string;
        sdp?: string;
    } | null;
    addTransceiver(tipo: "audio" | "video", opcoes?: {
        direction?: string;
    }): unknown;
    getTransceivers(): {
        direction: string;
        sender: {
            track: unknown;
            replaceTrack(track: unknown): Promise<void>;
        };
    }[];
    createOffer(): Promise<{
        type: "offer";
        sdp: string;
    }>;
    createAnswer(): Promise<{
        type: "answer";
        sdp: string;
    }>;
    setLocalDescription(descricao: {
        type: string;
        sdp?: string;
    }): Promise<void>;
    setRemoteDescription(descricao: {
        type: string;
        sdp?: string;
    }): Promise<void>;
    addIceCandidate(candidato: unknown): Promise<void>;
    close(): void;
    onicecandidate: ((evento: {
        candidate: unknown;
    }) => void) | null;
    ontrack: ((evento: {
        track: unknown;
    }) => void) | null;
}
/** Fonte de áudio: de onde sai a track que o bot publica. */
export interface FonteDeAudio {
    createTrack(): unknown;
}
export interface OpcoesDeVoz {
    transporte: TransporteDeVoz;
    /**
     * A track que o bot publica. Sem ela, a voz cria uma a partir de
     * `transporte.criarFonteDeAudio()` — e você alimenta a fonte (ver audio.ts).
     */
    track?: unknown;
    /** O que fazer com o áudio que chega dos outros pares. */
    aoReceberTrack?: (peerId: string, track: unknown) => void;
    log?: (mensagem: string) => void;
}
export interface EntradaNaVoz {
    code: string;
    nome: string;
    /** O id do bot na sala (é o que resolve a oferta cruzada). */
    eu: string;
    peers: {
        id: string;
        nome: string;
        bot?: boolean;
    }[];
}
export declare class Voz {
    #private;
    constructor(bot: Bot, opcoes: OpcoesDeVoz);
    /** Canal em que o bot está (null = fora da voz). */
    get canal(): string | null;
    /** A track publicada; criada sob demanda quando não veio nas opções. */
    get track(): unknown;
    /** Entra no canal e oferece para quem já está lá. */
    entrar(code: string): Promise<EntradaNaVoz>;
    sair(): void;
}
//# sourceMappingURL=voz.d.ts.map