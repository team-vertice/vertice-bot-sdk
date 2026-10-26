// Audio + video example: a "TV" bot that publishes a generated test pattern and
// a beep once per second, so both the screen panel and the audio path can be
// checked without a browser sharing anything. The picture rides the same
// `video[0]` m-line the clients use for the screen and the beep goes on
// `audio[0]`; no server change is needed (the media is peer-to-peer WebRTC).
//
//   VERTICE_BOT_TOKEN=vtb_… VERTICE_URL=http://localhost:8080 node dist/exemplos/tv.js
//
// Or put the variables in a `.env` at the package root (template: `.env.example`).
// The panel must grant the voice channel (Bots tab).
//
// Commands: `!tv [SALA]` enters and starts transmitting picture and sound,
// `!parar` takes both off the air but stays in the room, `!sair` stops and
// leaves, `!quadros` reports how many frames were generated.
import "./ambiente.js";
import { Bot, Voz, criarTransporteWrtc } from "../src/index.js";
import type { FonteDeAudio } from "../src/index.js";

const token = process.env.VERTICE_BOT_TOKEN;
if (!token) {
  console.error(
    "Falta VERTICE_BOT_TOKEN: defina no `.env` (raiz do pacote) ou no comando, " +
      "ex.: VERTICE_BOT_TOKEN=vtb_… npm run tv — o `vtb_…` vem do painel, aba Bots.",
  );
  process.exit(1);
}

/** Reads a positive number from the environment, falling back to `padrao`. */
const numero = (valor: string | undefined, padrao: number, minimo: number): number => {
  const lido = Number(valor);
  return Number.isFinite(lido) && lido >= minimo ? lido : padrao;
};

/** Rounds to an even number: I420 needs even width and height. */
const par = (valor: number, minimo: number): number => Math.max(minimo, Math.round(valor / 2) * 2);

const CANAL = process.env.VERTICE_CANAL ?? "PATIO";
// Small picture and few frames on purpose: the mesh sends the video once per
// peer, and a test pattern does not need cinema quality.
const largura = par(numero(process.env.VERTICE_VIDEO_LARGURA, 320, 16), 16);
const altura = par(numero(process.env.VERTICE_VIDEO_ALTURA, 180, 16), 16);
const quadrosPorSegundo = Math.min(30, numero(process.env.VERTICE_VIDEO_FPS, 10, 1));

const bot = new Bot({
  token,
  baseUrl: process.env.VERTICE_URL ?? "http://localhost:8080",
  intents: ["MESSAGES"],
  log: (linha) => console.log(`[${new Date().toISOString()}] ${linha}`),
});

// `@roamhq/wrtc` is loaded only here: without voice, the bot never needs it.
const transporte = await criarTransporteWrtc();
// The audio track is fed by `tocarBipe` below; without `track`, `Voz` would
// create its own source and the bot would publish silence.
const fonteDeAudio = transporte.criarFonteDeAudio();
const voz = new Voz(bot, {
  transporte,
  track: fonteDeAudio.createTrack(),
  // Logging the incoming tracks shows the mesh is alive.
  aoReceberTrack: (peerId, track) => {
    const tipo = (track as { kind?: string }).kind ?? "?";
    console.log(`[tv] recebi uma track de ${tipo} de ${peerId}`);
  },
  log: (linha) => console.log(`[voz] ${linha}`),
});

/** One I420 colour (BT.601 limited range). */
interface CorI420 {
  /** Luma: 16 is black, 235 is white. */
  y: number;
  /** Blue-difference chroma; 128 is neutral. */
  u: number;
  /** Red-difference chroma; 128 is neutral. */
  v: number;
}

/** The classic seven colour bars, left to right. */
const BARRAS: readonly CorI420[] = [
  { y: 235, u: 128, v: 128 }, // white
  { y: 210, u: 16, v: 146 }, // yellow
  { y: 170, u: 166, v: 16 }, // cyan
  { y: 145, u: 54, v: 34 }, // green
  { y: 106, u: 202, v: 222 }, // magenta
  { y: 81, u: 90, v: 240 }, // red
  { y: 41, u: 240, v: 110 }, // blue
];

/** Black: the bottom strip, so the moving bar has contrast. */
const PRETO: CorI420 = { y: 16, u: 128, v: 128 };

/**
 * Builds the static part of the pattern: colour bars on top, black strip at the
 * bottom. Chroma is written per 2×2 block, which is the I420 sampling.
 */
const criarPadrao = (): Uint8ClampedArray => {
  // I420: Y (largura × altura) + U and V (a quarter each) = 1,5 byte per pixel.
  const quadro = new Uint8ClampedArray(largura * altura * 1.5);
  const pixels = largura * altura;
  const meiaLargura = largura / 2;
  const meiaAltura = altura / 2;
  const inicioFaixa = Math.floor(altura * 0.75);
  for (let blocoY = 0; blocoY < meiaAltura; blocoY += 1) {
    const linha = blocoY * 2;
    for (let blocoX = 0; blocoX < meiaLargura; blocoX += 1) {
      const coluna = blocoX * 2;
      const cor =
        linha >= inicioFaixa
          ? PRETO
          : BARRAS[Math.min(BARRAS.length - 1, Math.floor((coluna * BARRAS.length) / largura))]!;
      quadro[linha * largura + coluna] = cor.y;
      quadro[linha * largura + coluna + 1] = cor.y;
      quadro[(linha + 1) * largura + coluna] = cor.y;
      quadro[(linha + 1) * largura + coluna + 1] = cor.y;
      const indice = blocoY * meiaLargura + blocoX;
      quadro[pixels + indice] = cor.u;
      quadro[pixels + meiaLargura * meiaAltura + indice] = cor.v;
    }
  }
  return quadro;
};

const padrao = criarPadrao();
const quadro = new Uint8ClampedArray(padrao.length);
// Bar and step stay even so they never split a chroma block in half.
const larguraBarra = par(Math.round(largura / 16), 2);
const limite = largura - larguraBarra;
const passo = Math.min(limite, par(Math.round(largura / (quadrosPorSegundo * 4)), 2));
let posicao = 0;
let quadrosGerados = 0;

/**
 * Paints the moving marker over the pattern: a white bar with a black left edge
 * (the white shows up on the black strip, the black edge on the light bars).
 */
const pintarBarra = (): void => {
  for (let coluna = posicao; coluna < posicao + larguraBarra; coluna += 1) {
    const tom = coluna < posicao + 2 ? PRETO.y : 235;
    for (let linha = 0; linha < altura; linha += 1) quadro[linha * largura + coluna] = tom;
  }
  // Neutral chroma on the 2×2 blocks the bar covers; without it the bars would
  // bleed their colour into the white marker.
  const pixels = largura * altura;
  const meiaLargura = largura / 2;
  const meiaAltura = altura / 2;
  for (let blocoY = 0; blocoY < meiaAltura; blocoY += 1) {
    for (let blocoX = posicao / 2; blocoX < (posicao + larguraBarra) / 2; blocoX += 1) {
      const indice = blocoY * meiaLargura + blocoX;
      quadro[pixels + indice] = 128;
      quadro[pixels + meiaLargura * meiaAltura + indice] = 128;
    }
  }
};

const fonteDeVideo = voz.fonteDeVideo;
const trackDeVideo = fonteDeVideo.createTrack();

/** Paints one frame, hands it to the source and advances the marker. */
const enviarQuadro = (): void => {
  quadro.set(padrao);
  pintarBarra();
  fonteDeVideo.onFrame?.({ width: largura, height: altura, data: quadro });
  quadrosGerados += 1;
  posicao += passo;
  if (posicao > limite) posicao = 0;
};

let pintando: ReturnType<typeof setInterval> | null = null;

/** Starts feeding frames (idempotent). */
const comecarQuadros = (): void => {
  if (pintando) return;
  // One frame now: the panel already has something while the SDP is renegotiated.
  enviarQuadro();
  pintando = setInterval(enviarQuadro, Math.max(1, Math.round(1000 / quadrosPorSegundo)));
  // Without `unref` the process would not exit while the picture runs.
  pintando.unref?.();
};

/** Stops feeding frames; the track stays as it is. */
const pararQuadros = (): void => {
  if (pintando) clearInterval(pintando);
  pintando = null;
};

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

/** wrtc only accepts blocks of 480 samples at 48 kHz (10 ms). */
const AMOSTRAS_POR_BLOCO = 480;
/** 12 blocks = 120 ms of beep at the start of every second. */
const BLOCOS_DO_BIPE = 12;
const BLOCOS_POR_SEGUNDO = 100;
const TOM_DO_BIPE = numero(process.env.VERTICE_TOM, 1000, 20);

/**
 * Feeds the audio source with a short beep at the start of every second: it is
 * the audio counterpart of the moving bar — if the beep stops, audio stopped.
 *
 * @param fonte The transport source (`transporte.criarFonteDeAudio()`).
 * @param frequencia Beep frequency in Hz.
 * @param amplitude 0…1; anything above 0.5 starts to clip.
 * @returns A function that stops feeding (the source then sends silence).
 */
const tocarBipe = ({
  fonte,
  frequencia = TOM_DO_BIPE,
  amplitude = 0.15,
}: {
  fonte: FonteDeAudio;
  frequencia?: number;
  amplitude?: number;
}): (() => void) => {
  const comDados = fonte as FonteComDados;
  const passo = (2 * Math.PI * frequencia) / 48_000;
  const limite = Math.max(0, Math.min(1, amplitude)) * 0x7fff;
  // 10 ms of fade at each end of the beep, so it does not click.
  const ataque = AMOSTRAS_POR_BLOCO;
  const total = BLOCOS_DO_BIPE * AMOSTRAS_POR_BLOCO;
  let fase = 0;
  let bloco = 0;
  let amostraDoBipe = 0;

  const timer = setInterval(() => {
    const amostras = new Int16Array(AMOSTRAS_POR_BLOCO);
    if (bloco === 0) amostraDoBipe = 0;
    if (bloco < BLOCOS_DO_BIPE) {
      for (let i = 0; i < AMOSTRAS_POR_BLOCO; i += 1) {
        const ganho = Math.min(
          1,
          amostraDoBipe / ataque,
          (total - 1 - amostraDoBipe) / ataque,
        );
        amostras[i] = Math.round(Math.sin(fase) * limite * Math.max(0, ganho));
        fase += passo;
        if (fase > 2 * Math.PI) fase -= 2 * Math.PI;
        amostraDoBipe += 1;
      }
    }
    comDados.onData({
      samples: amostras,
      sampleRate: 48_000,
      bitsPerSample: 16,
      channelCount: 1,
      numberOfFrames: AMOSTRAS_POR_BLOCO,
    });
    bloco = (bloco + 1) % BLOCOS_POR_SEGUNDO;
  }, 10);
  // Without `unref` the process would not exit while the beep loop runs.
  timer.unref?.();
  return () => clearInterval(timer);
};

let bipando: (() => void) | null = null;

/** Starts the beep loop (idempotent). */
const comecarBipe = (): void => {
  bipando ??= tocarBipe({ fonte: fonteDeAudio });
};

/** Stops the beep loop; the audio track stays, now sending silence. */
const pararBipe = (): void => {
  bipando?.();
  bipando = null;
};

/** Starts picture and sound together. */
const comecarTransmissao = (): void => {
  comecarQuadros();
  comecarBipe();
};

/** Stops picture and sound; the tracks stay published, now silent. */
const pararTransmissao = (): void => {
  pararQuadros();
  pararBipe();
};

/** Joins the room (when needed), publishes the track and starts the media. */
async function ligar(alvo: string): Promise<string> {
  // Publish before joining: the first offer already carries the video, so the
  // join does not need a renegotiation in the middle of the SDP exchange.
  if (voz.video !== trackDeVideo) await voz.transmitir(trackDeVideo);
  const sala = voz.canal ?? (await voz.entrar(alvo)).code;
  // Media is already flowing when the first offer goes out: no black picture.
  comecarTransmissao();
  return sala;
}

/** `!tv [SALA]` enters the voice room and starts publishing the pattern. */
bot.command(
  "tv",
  { descricao: "entra na voz e transmite imagem e som de teste" },
  async ({ mensagem, args, responder }) => {
    const alvo = args[0]?.toUpperCase() ?? mensagem.autorVoz?.code ?? CANAL;
    try {
      const sala = await ligar(alvo);
      await responder(
        `no ar em ${sala}: ${largura}×${altura} a ${quadrosPorSegundo} q/s, ` +
          `bipe de ${TOM_DO_BIPE} Hz — use !parar para sair do ar e !sair para deixar a sala`,
      );
    } catch (erro) {
      // Uma entrada que falhou não pode deixar o bot achando que está no ar.
      if (!voz.canal) await voz.transmitir(null);
      pararTransmissao();
      await responder(`não consegui transmitir: ${erro instanceof Error ? erro.message : erro}`);
    }
  },
);

/** `!parar` takes the picture and the beep off the air, staying in the room. */
bot.command("parar", { descricao: "para de transmitir áudio e vídeo" }, async ({ responder }) => {
  const estava = Boolean(voz.video);
  pararTransmissao();
  await voz.transmitir(null);
  await responder(
    estava
      ? "parei de transmitir (imagem e som; continuo na sala)"
      : "eu já não estava transmitindo",
  );
});

/** `!sair` stops transmitting and leaves the voice room. */
bot.command("sair", { descricao: "para de transmitir e sai da voz" }, async ({ responder }) => {
  if (!voz.canal) return void (await responder("eu não estou na voz"));
  pararTransmissao();
  await voz.transmitir(null);
  voz.sair();
  await responder("saí da voz");
});

/** `!quadros` reports the generator: useful to prove the bot is still alive. */
bot.command("quadros", { descricao: "quantos quadros já foram gerados" }, async ({ responder }) => {
  const onde = voz.canal ?? "fora da voz";
  const estado = voz.video ? "transmitindo" : "parado";
  await responder(
    `${quadrosGerados} quadro(s) gerados em ${largura}×${altura}; ${onde}, ${estado}`,
  );
});

// Losing the room (access revoked, `!sair`, reconnection) must not leave timers
// running forever: the media sources run only while there is a room.
bot.on("voice.left", ({ code, motivo }) => {
  pararTransmissao();
  console.log(`[tv] saiu de ${code} (${motivo}); imagem e som parados`);
});

/** Logs messages so the operator can see the channel while testing the picture. */
bot.on("message.created", (mensagem) => {
  if (mensagem.autorBot) return;
  console.log(`${mensagem.autor}: ${mensagem.texto ?? "(sem texto)"}`);
});

await bot.start();
console.log(
  `conectado como @${bot.bot?.usuario}; use !tv para publicar ` +
    `o padrão ${largura}×${altura} a ${quadrosPorSegundo} q/s com bipe de ${TOM_DO_BIPE} Hz`,
);

/** Stops the media, leaves the room, closes the gateway and the transport. */
const encerrar = async () => {
  pararTransmissao();
  if (voz.canal) {
    await voz.transmitir(null);
    voz.sair();
  }
  await bot.stop();
  transporte.fechar();
  process.exit(0);
};
for (const sinal of ["SIGINT", "SIGTERM"] as const) process.on(sinal, () => void encerrar());
