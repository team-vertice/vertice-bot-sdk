import type { FonteDeAudio } from "./voz.js";
export interface OpcoesDoTom {
    /** A fonte do transporte (`transporte.criarFonteDeAudio()`). */
    fonte: FonteDeAudio;
    /** Em Hz. 440 é o lá de afinação. */
    frequencia?: number;
    /** 0…1. Acima de 0,5 começa a distorcer. */
    amplitude?: number;
    /** 48 kHz: o wrtc exige blocos de 480 amostras. */
    sampleRate?: number;
}
/**
 * Começa a tocar e devolve a função que para. Deixe rodando enquanto o bot
 * estiver na sala: parar no meio deixa o par com silêncio, não com erro.
 */
export declare function tocarTom({ fonte, frequencia, amplitude, sampleRate, }: OpcoesDoTom): () => void;
//# sourceMappingURL=audio.d.ts.map