// What the bot plays: a pure tone, with no file and no dependency.
//
// The source comes from the transport (`OpusScript` in this SDK): it receives
// 10 ms blocks — 480 samples at 48 kHz, the only frame size the transport
// accepts. This is the shortest possible "real audio" example; reading a file
// is just feeding the same source from somewhere else.
import type { AudioSource } from "./voice.js";

/** Audio source that accepts raw PCM blocks (the shape this transport has). */
interface SourceWithPcm extends AudioSource {
  /** Pushes one PCM block into the source. */
  onData(data: {
    /** Interleaved signed 16-bit samples. */
    samples: Int16Array;
    /** Sample rate in Hz (48 kHz for the bot). */
    sampleRate: number;
    /** Bits per sample (16). */
    bitsPerSample: number;
    /** Number of channels (1 = mono). */
    channelCount: number;
    /** Frames in this block (480 at 48 kHz, i.e. 10 ms). */
    numberOfFrames: number;
  }): void;
}

/** Everything `playTone` needs in order to publish a sine wave. */
export interface ToneOptions {
  /** The transport source (`transport.createAudioSource()`). */
  source: AudioSource;
  /** Frequency in Hz. 440 is concert A. */
  frequency?: number;
  /** 0…1. Anything above 0.5 starts to clip and distort. */
  amplitude?: number;
  /** 48 kHz: the voice transport expects blocks of 480 samples. */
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
 * const source = transport.createAudioSource();
 * const stop = playTone({ source, frequency: 440, amplitude: 0.15 });
 * // …later, on shutdown:
 * stop();
 * ```
 */
export function playTone({
  source,
  frequency = 440,
  amplitude = 0.2,
  sampleRate = 48_000,
}: ToneOptions): () => void {
  const withPcm = source as SourceWithPcm;
  // 10 ms per block: it is the frame size of this transport's OpusPacketizer.
  const frames = Math.round(sampleRate / 100);
  const step = (2 * Math.PI * frequency) / sampleRate;
  const limit = Math.max(0, Math.min(1, amplitude)) * 0x7fff;
  let phase = 0;

  const timer = setInterval(() => {
    const samples = new Int16Array(frames);
    for (let i = 0; i < frames; i += 1) {
      samples[i] = Math.round(Math.sin(phase) * limit);
      phase += step;
      if (phase > 2 * Math.PI) phase -= 2 * Math.PI;
    }
    withPcm.onData({
      samples,
      sampleRate,
      bitsPerSample: 16,
      channelCount: 1,
      numberOfFrames: frames,
    });
  }, 10);
  // Without `unref` the process would not exit while the tone plays — and the
  // bot must be able to leave the room and still shut down cleanly.
  timer.unref?.();
  return () => clearInterval(timer);
}
