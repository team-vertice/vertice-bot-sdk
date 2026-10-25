// Transporte de voz para Node: `@roamhq/wrtc` (dependência opcional).
//
// É carregado só quando alguém usa voz — quem só conversa por texto nunca baixa
// binário nativo. O spike no Node 24 (ABI 137) está documentado no README.
import type { ConexaoDeVoz, FonteDeAudio, TransporteDeVoz } from "./voz.js";
import type { ServidorIce } from "./tipos.js";

interface ModuloWrtc {
  RTCPeerConnection: new (config: unknown) => ConexaoDeVoz;
  nonstandard: { RTCAudioSource: new () => FonteDeAudio & {
    onData(dados: {
      samples: Int16Array;
      sampleRate: number;
      bitsPerSample: number;
      channelCount: number;
      numberOfFrames: number;
    }): void;
  } };
}

let carregado: ModuloWrtc | null = null;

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

/** O mesmo formato de `RTCPeerConnection` que o navegador usa. */
export async function criarTransporteWrtc(): Promise<TransporteDeVoz> {
  const wrtc = await carregarWrtc();
  const abertas = new Set<ConexaoDeVoz>();
  return {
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
    criarFonteDeAudio: () => new wrtc.nonstandard.RTCAudioSource(),
    fechar() {
      for (const conexao of abertas) conexao.close();
      abertas.clear();
    },
  };
}
