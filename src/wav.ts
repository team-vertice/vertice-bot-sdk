// WAV of a pure tone — no sample file in the repository and no dependency.
//
// It serves two purposes: sending a voice "note" to the chat and exercising the
// upload path without needing a recorded audio file.
const HEADER_BYTES = 44;

/** Shape of the generated WAV. Every field is optional. */
export interface WavOptions {
  /** Duration in seconds (clamped to a 0.05 s minimum). */
  seconds?: number;
  /** Frequency in Hz. 440 is concert A. */
  frequency?: number;
  /** 0…1. */
  amplitude?: number;
  /** Sample rate in Hz; 48 kHz matches the voice transport. */
  sampleRate?: number;
}

/**
 * Builds an in-memory WAV file containing a sine wave.
 *
 * Output is 16-bit PCM, mono, little-endian — what any player and the client's
 * `<audio>` element can play without conversion. Useful to post a quick voice
 * message (`bot.sendVoice`) or to test the upload path end to end.
 *
 * @param options Tone and container parameters; defaults to one second at 440 Hz.
 * @returns The complete `.wav` file as bytes, header included.
 *
 * @example
 * ```ts
 * const wav = toneWav({ seconds: 2, frequency: 330, amplitude: 0.2 });
 * await bot.sendVoice("MURAL", wav, { name: "note.wav" });
 * ```
 */
export function toneWav({
  seconds = 1,
  frequency = 440,
  amplitude = 0.2,
  sampleRate = 48_000,
}: WavOptions = {}): Uint8Array {
  const frames = Math.max(1, Math.round(sampleRate * Math.max(0.05, seconds)));
  const bytes = new Uint8Array(HEADER_BYTES + frames * 2);
  const view = new DataView(bytes.buffer);
  const write = (position: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) view.setUint8(position + i, value.charCodeAt(i));
  };

  write(0, "RIFF");
  view.setUint32(4, 36 + frames * 2, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true); // size of the fmt block
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // bytes per second
  view.setUint16(32, 2, true); // block alignment
  view.setUint16(34, 16, true); // bits per sample
  write(36, "data");
  view.setUint32(40, frames * 2, true);

  const limit = Math.max(0, Math.min(1, amplitude)) * 0x7fff;
  const step = (2 * Math.PI * frequency) / sampleRate;
  let phase = 0;
  for (let i = 0; i < frames; i += 1) {
    view.setInt16(HEADER_BYTES + i * 2, Math.round(Math.sin(phase) * limit), true);
    phase += step;
    if (phase > 2 * Math.PI) phase -= 2 * Math.PI;
  }
  return bytes;
}
