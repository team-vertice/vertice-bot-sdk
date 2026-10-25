// What the bot plays: a pure tone, with no file and no dependency.
//
// The source comes from the transport (`RTCAudioSource` in wrtc): it receives
// 10 ms blocks — 480 samples at 48 kHz, the only frame size wrtc accepts. This
// is the shortest possible "real audio" example; reading a file is just feeding
// the same source from somewhere else.
import type { FonteDeAudio } from "./voz.js";

/** Audio source that accepts raw PCM blocks (the shape `RTCAudioSource` has). */
interface FonteComDados extends FonteDeAudio {
  /** Pushes one PCM block into the source. */
  onData(dados: {
    /** Interleaved signed 16-bit samples. */
    samples: Int16Array;
    /** Sample rate in Hz (48 kHz for wrtc). */
    sampleRate: number;
    /** Bits per sample (16). */
    bitsPerSample: number;
    /** Number of channels (1 = mono). */
    channelCount: number;
    /** Frames in this block (480 at 48 kHz, i.e. 10 ms). */
    numberOfFrames: number;
  }): void;
}

/** Everything `tocarTom` needs in order to publish a sine wave. */
export interface OpcoesDoTom {
  /** The transport source (`transporte.criarFonteDeAudio()`). */
  fonte: FonteDeAudio;
  /** Frequency in Hz. 440 is concert A. */
  frequencia?: number;
  /** 0…1. Anything above 0.5 starts to clip and distort. */
  amplitude?: number;
  /** 48 kHz: wrtc requires blocks of 480 samples. */
  sampleRate?: number;
}

/**
 * Starts playing the tone on the given source.
 *
 * Keep the returned stop function for as long as the bot stays in the room:
 * stopping mid-flight leaves the peer with silence, not with an error — which
 * is exactly what a bot that stops speaking should do.
 *
 * @param options Tone parameters; every field has a sensible default.
 * @returns A function that stops the tone and clears its timer.
 *
 * @example
 * ```ts
 * const fonte = transporte.criarFonteDeAudio();
 * const parar = tocarTom({ fonte, frequencia: 440, amplitude: 0.15 });
 * // …later, on shutdown:
 * parar();
 * ```
 */
export function tocarTom({
  fonte,
  frequencia = 440,
  amplitude = 0.2,
  sampleRate = 48_000,
}: OpcoesDoTom): () => void {
  const comDados = fonte as FonteComDados;
  // 10 ms per block: it is the frame size of wrtc's RTCAudioSource.
  const quadros = Math.round(sampleRate / 100);
  const passo = (2 * Math.PI * frequencia) / sampleRate;
  const limite = Math.max(0, Math.min(1, amplitude)) * 0x7fff;
  let fase = 0;

  const timer = setInterval(() => {
    const amostras = new Int16Array(quadros);
    for (let i = 0; i < quadros; i += 1) {
      amostras[i] = Math.round(Math.sin(fase) * limite);
      fase += passo;
      if (fase > 2 * Math.PI) fase -= 2 * Math.PI;
    }
    comDados.onData({
      samples: amostras,
      sampleRate,
      bitsPerSample: 16,
      channelCount: 1,
      numberOfFrames: quadros,
    });
  }, 10);
  // Without `unref` the process would not exit while the tone plays — and the
  // bot must be able to leave the room and still shut down cleanly.
  timer.unref?.();
  return () => clearInterval(timer);
}
