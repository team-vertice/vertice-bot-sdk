// Voice transport for Node: `werift`.
//
// It is loaded only when someone actually uses voice — a text-only bot never
// pays for the WebRTC stack. `werift` is a browser-compatible WebRTC
// implementation that runs on Node: a single pure-JS dependency tree
// (PeerConnection, MediaStream, RTP/RTCP) with full types, so the bot's voice
// path needs nothing behind a native loading layer.
//
// The `Voice` mesh code in voice.ts is decoupled from the transport: it only
// uses the `VoiceTransport` / `VoiceConnection` / `AudioSource` / `VideoSource`
// interfaces, so swapping the engine does not change a single wire field.

import OpusScript from "opusscript";
import { encode as encodeWebp } from "@stacksjs/ts-webp";
import type {
  VoiceConnection,
  AudioSource,
  VideoSource,
  VoiceTransport,
} from "./voice.js";
import type { IceServer } from "./types.js";

/** The `werift` module, loaded dynamically so text-only bots never import it. */
type WeriftModule = typeof import("werift");

/** Opus RTP payload type (RFC 7587). The bot's `audio[0]` m-line speaks
 *  Opus at 48 kHz mono, 10 ms frames. */
const AUDIO_PAYLOAD_TYPE = 111;

/** Opus clock rate (Hz). The bot only speaks 48 kHz. */
const AUDIO_CLOCK_RATE = 48_000;

/** Mono: the bot's voice is a single channel. */
const AUDIO_CHANNELS = 1;

/** Frame size in ms. The SDK's `playTone` feeds 10 ms blocks. */
const AUDIO_FRAME_MS = 10;

/** Samples per 10 ms frame at 48 kHz: 480. */
const AUDIO_SAMPLES_PER_FRAME = (AUDIO_CLOCK_RATE / 1000) * AUDIO_FRAME_MS;

/** RTP timestamp step per 10 ms frame (48 kHz → 480). */
const AUDIO_TIMESTAMP_STEP = AUDIO_SAMPLES_PER_FRAME;

/** Max RTP payload size for an Opus packet (RFC 7587 forbids blind split). */
const AUDIO_MAX_PAYLOAD_SIZE = 1200;

/** VP8 RTP payload type. `werift`'s default video codec uses 96. */
const VIDEO_PAYLOAD_TYPE = 96;

/** VP8 RTP clock rate (Hz). */
const VIDEO_CLOCK_RATE = 90_000;

/** Max RTP payload size for a VP8 packet, leaving room for the descriptor. */
const VIDEO_MAX_PAYLOAD_SIZE = 1200;

/** WebP quality for the generated video frames (0…100). */
const VIDEO_QUALITY = 75;

/** A block of interleaved 16-bit PCM, as fed by `playTone` and friends. */
interface PcmBlock {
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
}

/** One I420 frame, as handed to {@link WeriftVideoSource.onFrame}. */
interface I420Frame {
  /** Frame width in pixels (must be even). */
  width: number;
  /** Frame height in pixels (must be even). */
  height: number;
  /** I420 planes: `width * height * 1.5` bytes. */
  data: Uint8ClampedArray;
}

/**
 * Audio source for the `werift` transport.
 *
 * It is an {@link AudioSource}: the `Voice` mesh creates the track and publishes
 * it on the first m-line; this source receives 10 ms PCM blocks and writes RTP
 * Opus packets into the track. The track is created with the codec the mesh
 * expects so the offer carries `a=rtpmap:111 OPUS/48000`.
 */
class WeriftAudioSource implements AudioSource {
  readonly #track: import("werift").MediaStreamTrack;
  readonly #encoder: OpusScript;
  readonly #packetizer: import("werift").OpusPacketizer;
  #timestamp = 0;
  #stopped = false;

  constructor(werift: WeriftModule) {
    const ssrc = (Math.random() * 0xffffffff) >>> 0;
    this.#track = new werift.MediaStreamTrack({
      kind: "audio",
      ssrc,
      codec: new werift.RTCRtpCodecParameters({
        payloadType: AUDIO_PAYLOAD_TYPE,
        mimeType: "audio/opus",
        clockRate: AUDIO_CLOCK_RATE,
      }),
    });

    // opusscript is a pure-JS Opus encoder (WASM builtin). Nothing to compile.
    this.#encoder = new OpusScript(AUDIO_CLOCK_RATE, AUDIO_CHANNELS);
    this.#packetizer = new werift.OpusPacketizer({
      maxPayloadSize: AUDIO_MAX_PAYLOAD_SIZE,
      payloadType: AUDIO_PAYLOAD_TYPE,
      ssrc,
    });
    // The first packet of a talkspurt is marked (RFC 3551).
    this.#packetizer.startTalkspurt();
  }

  /** The track the mesh publishes on `audio[0]`. */
  createTrack(): unknown {
    return this.#track;
  }

  /**
   * Encodes one PCM block and writes it as RTP into the published track.
   *
   * @param data Interleaved 16-bit PCM (480 frames at 48 kHz).
   */
  onData(data: PcmBlock): void {
    if (this.#stopped) return;
    const samples = data.samples;
    if (
      data.sampleRate !== AUDIO_CLOCK_RATE ||
      data.channelCount !== AUDIO_CHANNELS ||
      samples.length !== AUDIO_SAMPLES_PER_FRAME
    )
      throw new Error(
        `The werift audio source expects ${AUDIO_SAMPLES_PER_FRAME} mono samples at ${AUDIO_CLOCK_RATE} Hz (10 ms); ` +
          `got ${samples.length} sample(s), ${data.channelCount} channel(s) at ${data.sampleRate} Hz.`,
      );

    // opusscript consumes the raw bytes of a native-endian int16 buffer:
    // the same bytes the SDK produced. `byteLength` is samples * 2.
    const pcm = Buffer.from(
      samples.buffer,
      samples.byteOffset,
      samples.byteLength,
    );
    const opus = this.#encoder.encode(pcm, samples.length);

    // One Opus packet per 10 ms frame → one RTP packet per block.
    const packets = this.#packetizer.packetize(opus, this.#timestamp);
    for (const packet of packets) this.#track.writeRtp(packet);
    this.#timestamp = (this.#timestamp + AUDIO_TIMESTAMP_STEP) >>> 0;
  }

  /** Stops the source and releases the Opus encoder. */
  stop(): void {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#track.stop();
    try {
      this.#encoder.delete();
    } catch {
      // The WASM module may already be torn down.
    }
  }
}

/**
 * Video source for the `werift` transport.
 *
 * The source receives I420 frames and publishes them as VP8 keyframes. `werift`
 * does not ship a video encoder, so the frames are converted to RGBA and
 * compressed with the pure-TypeScript WebP encoder; the `VP8 ` chunk inside a
 * lossy WebP is a complete VP8 keyframe, which is exactly what the RTP
 * packetizer expects.
 */
class WeriftVideoSource implements VideoSource {
  readonly #track: import("werift").MediaStreamTrack;
  readonly #packetizer: import("werift").Vp8Packetizer;
  #timestamp = 0;
  #lastFrameAt = 0;
  #stopped = false;

  constructor(werift: WeriftModule) {
    const ssrc = (Math.random() * 0xffffffff) >>> 0;
    this.#track = new werift.MediaStreamTrack({
      kind: "video",
      ssrc,
      codec: new werift.RTCRtpCodecParameters({
        payloadType: VIDEO_PAYLOAD_TYPE,
        mimeType: "video/VP8",
        clockRate: VIDEO_CLOCK_RATE,
      }),
    });
    this.#packetizer = new werift.Vp8Packetizer({
      maxPayloadSize: VIDEO_MAX_PAYLOAD_SIZE,
      payloadType: VIDEO_PAYLOAD_TYPE,
      ssrc,
    });
  }

  /** The track the mesh publishes on `video[0]`. */
  createTrack(): unknown {
    return this.#track;
  }

  /**
   * Encodes one I420 frame and writes it as RTP into the published track.
   *
   * @param frame I420 frame; width and height must be even.
   */
  onFrame(frame: I420Frame): void {
    if (this.#stopped) return;
    const rgba = i420ToRgba(frame);
    const webp = encodeWebp(
      { data: rgba, width: frame.width, height: frame.height },
      { lossless: false, quality: VIDEO_QUALITY },
    );
    const vp8 = vp8FromWebp(webp);

    // RTP timestamps use a 90 kHz clock. Use the wall clock between frames so a
    // variable frame rate still produces a sane timeline.
    const now = performance.now();
    if (this.#lastFrameAt > 0)
      this.#timestamp =
        (this.#timestamp +
          Math.max(1, Math.round((now - this.#lastFrameAt) * 90))) >>>
        0;
    this.#lastFrameAt = now;

    for (const packet of this.#packetizer.packetize(vp8, this.#timestamp))
      this.#track.writeRtp(packet);
  }

  /** Stops the source. */
  stop(): void {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#track.stop();
  }
}

/**
 * Converts an I420 frame to RGBA (BT.601 limited range), the input the WebP
 * encoder expects.
 *
 * @param frame I420 frame.
 * @returns RGBA bytes (`width * height * 4`).
 */
function i420ToRgba({
  width,
  height,
  data,
}: I420Frame): Uint8Array {
  if (width <= 0 || height <= 0 || width % 2 !== 0 || height % 2 !== 0)
    throw new Error("I420 video needs a positive, even width and height.");
  const pixels = width * height;
  const chromaWidth = width / 2;
  const chromaHeight = height / 2;
  const chromaPixels = chromaWidth * chromaHeight;
  if (data.length < pixels + 2 * chromaPixels)
    throw new Error(
      `I420 frame is too short: expected ${pixels + 2 * chromaPixels} bytes, got ${data.length}.`,
    );

  const rgba = new Uint8Array(pixels * 4);
  const uOffset = pixels;
  const vOffset = pixels + chromaPixels;
  for (let y = 0; y < height; y += 1) {
    const chromaRow = (y >> 1) * chromaWidth;
    for (let x = 0; x < width; x += 1) {
      const luma = data[y * width + x] ?? 0;
      const u = (data[uOffset + chromaRow + (x >> 1)] ?? 128) - 128;
      const v = (data[vOffset + chromaRow + (x >> 1)] ?? 128) - 128;
      const c = luma - 16;
      const index = (y * width + x) * 4;
      rgba[index] = clampByte((298 * c + 409 * v + 128) >> 8);
      rgba[index + 1] = clampByte((298 * c - 100 * u - 208 * v + 128) >> 8);
      rgba[index + 2] = clampByte((298 * c + 516 * u + 128) >> 8);
      rgba[index + 3] = 255;
    }
  }
  return rgba;
}

/** Clamps a colour component to 0…255. */
function clampByte(value: number): number {
  return value < 0 ? 0 : value > 255 ? 255 : value;
}

/**
 * Extracts the raw VP8 keyframe from a lossy WebP file.
 *
 * @param webp Complete `RIFF/WEBP` byte stream.
 * @returns The VP8 bitstream, ready for the RTP packetizer.
 */
function vp8FromWebp(webp: Uint8Array): Buffer {
  if (webp.length < 20 || ascii(webp, 0, 4) !== "RIFF" || ascii(webp, 8, 4) !== "WEBP")
    throw new Error("The WebP encoder returned an invalid file.");
  // Walk the RIFF chunks: each header is fourCC + little-endian size, and the
  // payload is padded to an even length. A lossy WebP carries a `VP8 ` chunk
  // with a complete VP8 keyframe.
  let offset = 12;
  while (offset + 8 <= webp.length) {
    const fourCC = ascii(webp, offset, 4);
    const size =
      (webp[offset + 4] ?? 0) |
      ((webp[offset + 5] ?? 0) << 8) |
      ((webp[offset + 6] ?? 0) << 16) |
      ((webp[offset + 7] ?? 0) << 24);
    const start = offset + 8;
    if (start + size > webp.length) break;
    if (fourCC === "VP8 ")
      return Buffer.from(webp.buffer, webp.byteOffset + start, size);
    offset = start + size + (size & 1);
  }
  throw new Error("The WebP encoder did not produce a lossy VP8 frame.");
}

/** Reads four ASCII bytes from `buffer` at `offset`. */
function ascii(buffer: Uint8Array, offset: number, length: number): string {
  let text = "";
  for (let i = 0; i < length; i += 1)
    text += String.fromCharCode(buffer[offset + i] ?? 0);
  return text;
}

/**
 * Creates the Node voice transport backed by `werift`.
 *
 * The returned transport mirrors the browser's `RTCPeerConnection` API, so the
 * mesh code in voice.ts does not know which engine it is running on. Every
 * connection it opens is tracked, and `close()` closes them all.
 *
 * @returns A transport that creates peer connections and media sources.
 * @throws {Error} When `werift` is not installed (should not happen: it is a
 * declared dependency of the SDK).
 *
 * @example
 * ```ts
 * const transport = await createWeriftTransport();
 * const voice = new Voice(bot, { transport });
 * await voice.join("PATIO");
 * ```
 */
export async function createWeriftTransport(): Promise<VoiceTransport> {
  const werift = await import("werift");

  const openConnections = new Set<import("werift").RTCPeerConnection>();

  return {
    /** Opens a peer connection configured with the server-provided ICE servers. */
    createConnection({ iceServers }: { iceServers: IceServer[] }) {
      const connection = new werift.RTCPeerConnection({
        iceServers: iceServers.map((server) => ({
          urls: server.urls,
          ...(server.username ? { username: server.username } : {}),
          ...(server.credential ? { credential: server.credential } : {}),
        })),
      });
      openConnections.add(connection);
      // `werift` is API-compatible with the slice of RTCPeerConnection the mesh
      // uses; the cast keeps the transport boundary honest without leaking the
      // werift types into voice.ts.
      return connection as unknown as VoiceConnection;
    },

    /** Creates the PCM source that feeds the published audio track. */
    createAudioSource(): AudioSource {
      return new WeriftAudioSource(werift);
    },

    /** Creates the video source that publishes the bot's screen. */
    createVideoSource(): VideoSource {
      return new WeriftVideoSource(werift);
    },

    /** Closes every connection this transport opened. */
    close(): void {
      for (const connection of openConnections) {
        try {
          void connection.close().catch(() => {
            // Already closed.
          });
        } catch {
          // Already closed.
        }
      }
      openConnections.clear();
    },
  };
}
