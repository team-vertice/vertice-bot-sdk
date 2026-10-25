// WAV de um tom puro — sem arquivo de exemplo no repositório e sem dependência.
//
// Serve para dois casos: mandar um "recado" de voz no chat e testar o caminho de
// upload sem precisar de um áudio gravado.
const CABECALHO = 44;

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
export function wavDeTom({
  segundos = 1,
  frequencia = 440,
  amplitude = 0.2,
  sampleRate = 48_000,
}: OpcoesDoWav = {}): Uint8Array {
  const quadros = Math.max(1, Math.round(sampleRate * Math.max(0.05, segundos)));
  const bytes = new Uint8Array(CABECALHO + quadros * 2);
  const visao = new DataView(bytes.buffer);
  const texto = (posicao: number, valor: string) => {
    for (let i = 0; i < valor.length; i += 1) visao.setUint8(posicao + i, valor.charCodeAt(i));
  };

  texto(0, "RIFF");
  visao.setUint32(4, 36 + quadros * 2, true);
  texto(8, "WAVE");
  texto(12, "fmt ");
  visao.setUint32(16, 16, true); // tamanho do bloco fmt
  visao.setUint16(20, 1, true); // PCM
  visao.setUint16(22, 1, true); // mono
  visao.setUint32(24, sampleRate, true);
  visao.setUint32(28, sampleRate * 2, true); // bytes por segundo
  visao.setUint16(32, 2, true); // alinhamento do bloco
  visao.setUint16(34, 16, true); // bits por amostra
  texto(36, "data");
  visao.setUint32(40, quadros * 2, true);

  const limite = Math.max(0, Math.min(1, amplitude)) * 0x7fff;
  const passo = (2 * Math.PI * frequencia) / sampleRate;
  let fase = 0;
  for (let i = 0; i < quadros; i += 1) {
    visao.setInt16(CABECALHO + i * 2, Math.round(Math.sin(fase) * limite), true);
    fase += passo;
    if (fase > 2 * Math.PI) fase -= 2 * Math.PI;
  }
  return bytes;
}
