export interface OpcoesDoWav {
    /** Duração em segundos. */
    segundos?: number;
    frequencia?: number;
    /** 0…1. */
    amplitude?: number;
    sampleRate?: number;
}
/**
 * PCM 16 bits, mono, little-endian — o que qualquer player e o `<audio>` do
 * cliente tocam sem conversão.
 */
export declare function wavDeTom({ segundos, frequencia, amplitude, sampleRate, }?: OpcoesDoWav): Uint8Array;
//# sourceMappingURL=wav.d.ts.map