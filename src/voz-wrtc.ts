// Voice transport for Node: `@roamhq/wrtc` (an optional dependency).
//
// It is loaded only when someone actually uses voice — a text-only bot never
// downloads a native binary. The Node 24 spike (ABI 137) is documented in the
// README.
import type {
  ConexaoDeVoz,
  FonteDeAudio,
  FonteDeVideo,
  TransporteDeVoz,
} from "./voz.js";
import type { ServidorIce } from "./tipos.js";

/** The pieces of `@roamhq/wrtc` this SDK touches. */
interface ModuloWrtc {
  RTCPeerConnection: new (config: unknown) => ConexaoDeVoz;
  nonstandard: {
    /** Frame source: feed it I420 frames with `onFrame`. */
    RTCVideoSource: new () => FonteDeVideo;
    RTCAudioSource: new () => FonteDeAudio & {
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
    };
  };
}

/** Module cache: the native addon is imported at most once per process. */
let carregado: ModuloWrtc | null = null;

/**
 * Imports `@roamhq/wrtc` on first use.
 *
 * The import is dynamic on purpose: a bot that only handles text must not pay
 * for (or fail because of) a native dependency it never uses.
 *
 * @returns The wrtc module, memoised after the first call.
 * @throws {Error} With install instructions when the optional dependency is missing.
 */
async function carregarWrtc(): Promise<ModuloWrtc> {
  if (carregado) return carregado;
  try {
    const modulo = (await import("@roamhq/wrtc")) as unknown as
      | ModuloWrtc
      | { default: ModuloWrtc };
    carregado = "RTCPeerConnection" in modulo ? modulo : modulo.default;
    return carregado;
  } catch (erro) {
    throw new Error(
      "A voz do bot precisa de `@roamhq/wrtc`. Instale com `npm i @roamhq/wrtc` " +
        `no projeto do bot (o texto funciona sem ele). Detalhe: ${
          erro instanceof Error ? erro.message : String(erro)
        }`,
    );
  }
}

/**
 * Creates the Node voice transport backed by `@roamhq/wrtc`.
 *
 * The returned transport mirrors the browser's `RTCPeerConnection` API, so the
 * mesh code in voz.ts does not need to know which runtime it is running on.
 * Every connection it opens is tracked, and `fechar()` closes them all.
 *
 * @returns A transport that creates peer connections and audio sources.
 * @throws {Error} When `@roamhq/wrtc` is not installed.
 *
 * @example
 * ```ts
 * const transporte = await criarTransporteWrtc();
 * const voz = new Voz(bot, { transporte });
 * await voz.entrar("PATIO");
 * ```
 */
export async function criarTransporteWrtc(): Promise<TransporteDeVoz> {
  const wrtc = await carregarWrtc();
  const abertas = new Set<ConexaoDeVoz>();
  return {
    /** Opens a peer connection configured with the server-provided ICE servers. */
    criarConexao({ iceServers }: { iceServers: ServidorIce[] }) {
      const conexao = new wrtc.RTCPeerConnection({
        iceServers: iceServers.map((servidor) => ({
          urls: servidor.urls,
          ...(servidor.username ? { username: servidor.username } : {}),
          ...(servidor.credential ? { credential: servidor.credential } : {}),
        })),
      });
      abertas.add(conexao);
      return conexao;
    },
    /** Creates the PCM source that feeds the published audio track. */
    criarFonteDeAudio: () => new wrtc.nonstandard.RTCAudioSource(),
    criarFonteDeVideo: () => new wrtc.nonstandard.RTCVideoSource(),
    /** Closes every connection this transport opened. */
    fechar() {
      for (const conexao of abertas) conexao.close();
      abertas.clear();
    },
  };
}
