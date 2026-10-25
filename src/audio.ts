// O que o bot toca: um tom puro, sem arquivo e sem dependência.
//
// A fonte é a do transporte (`RTCAudioSource` no wrtc): ela recebe blocos de
// 10 ms — 480 amostras em 48 kHz, o único tamanho que o wrtc aceita. É o
// exemplo mais curto de "áudio de verdade"; ler um arquivo é alimentar a mesma
// fonte a partir de outro lugar.
import type { FonteDeAudio } from "./voz.js";

interface FonteComDados extends FonteDeAudio {
  onData(dados: {
    samples: Int16Array;
    sampleRate: number;
    bitsPerSample: number;
    channelCount: number;
    numberOfFrames: number;
  }): void;
}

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
export function tocarTom({
  fonte,
  frequencia = 440,
  amplitude = 0.2,
  sampleRate = 48_000,
}: OpcoesDoTom): () => void {
  const comDados = fonte as FonteComDados;
  // 10 ms por bloco: é o tamanho de quadro do RTCAudioSource do wrtc.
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
  // Sem `unref` o processo não morre enquanto o tom toca — e o bot deve poder
  // sair da sala e ainda encerrar limpo.
  timer.unref?.();
  return () => clearInterval(timer);
}
