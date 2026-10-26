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
// The bot joins `VERTICE_CANAL` on startup so its card — with the buttons
// `Transmitir`, `Parar` and `Sair` — shows up in the voice stage. The same
// actions exist as commands: `!tv [SALA]` enters and starts transmitting
// picture and sound, `!parar` takes both off the air but stays in the room,
// `!sair` stops and leaves, `!quadros` reports how many frames were generated.
import "./ambiente.js";
import { Bot, Voz, criarTransporteWrtc } from "../src/index.js";
import type { BotaoDeBot, FonteDeAudio } from "../src/index.js";

const token = process.env.VERTICE_BOT_TOKEN;
if (!token) {
  console.error(
    "Falta VERTICE_BOT_TOKEN: defina no `.env` (raiz do pacote) ou no comando, " +
      "ex.: VERTICE_BOT_TOKEN=vtb_… npm run tv — o `vtb_…` vem do painel, aba Bots.",
  );
  process.exit(1);
}

/** Reads a positive number from the environment, falling back to `padrao`. */
const numero = (
  valor: string | undefined,
  padrao: number,
  minimo: number,
): number => {
  const lido = Number(valor);
  return Number.isFinite(lido) && lido >= minimo ? lido : padrao;
};

/** Rounds to an even number: I420 needs even width and height. */
const par = (valor: number, minimo: number): number =>
  Math.max(minimo, Math.round(valor / 2) * 2);

/** Turns any thrown value into a printable message. */
const mensagemDe = (erro: unknown): string =>
  erro instanceof Error ? erro.message : String(erro);

const CANAL = process.env.VERTICE_CANAL ?? "PATIO";
// Small picture and few frames on purpose: the mesh sends the video once per
// peer, and a test pattern does not need cinema quality.
const largura = par(numero(process.env.VERTICE_VIDEO_LARGURA, 320, 16), 16);
const altura = par(numero(process.env.VERTICE_VIDEO_ALTURA, 180, 16), 16);
const quadrosPorSegundo = Math.min(
  30,
  numero(process.env.VERTICE_VIDEO_FPS, 10, 1),
);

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
          : BARRAS[
              Math.min(
                BARRAS.length - 1,
                Math.floor((coluna * BARRAS.length) / largura),
              )
            ]!;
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
const passo = Math.min(
  limite,
  par(Math.round(largura / (quadrosPorSegundo * 4)), 2),
);
let posicao = 0;
let quadrosGerados = 0;

/**
 * Paints the moving marker over the pattern: a white bar with a black left edge
 * (the white shows up on the black strip, the black edge on the light bars).
 */
const pintarBarra = (): void => {
  for (let coluna = posicao; coluna < posicao + larguraBarra; coluna += 1) {
    const tom = coluna < posicao + 2 ? PRETO.y : 235;
    for (let linha = 0; linha < altura; linha += 1)
      quadro[linha * largura + coluna] = tom;
  }
  // Neutral chroma on the 2×2 blocks the bar covers; without it the bars would
  // bleed their colour into the white marker.
  const pixels = largura * altura;
  const meiaLargura = largura / 2;
  const meiaAltura = altura / 2;
  for (let blocoY = 0; blocoY < meiaAltura; blocoY += 1) {
    for (
      let blocoX = posicao / 2;
      blocoX < (posicao + larguraBarra) / 2;
      blocoX += 1
    ) {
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
  pintando = setInterval(
    enviarQuadro,
    Math.max(1, Math.round(1000 / quadrosPorSegundo)),
  );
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

/** Card icons (inline SVG, sanitised by the client before becoming DOM). */
const ICONE_TRANSMITIR =
  '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>';
const ICONE_PARAR = '<svg viewBox="0 0 24 24"><path d="M6 6h12v12H6z"/></svg>';
const ICONE_SAIR =
  '<svg viewBox="0 0 24 24"><path d="M10 17l5-5-5-5v3H3v4h7zM13 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-6v-2h6V5h-6z"/></svg>';
const POPUP = `<svg fill="#000000" width="800px" height="800px" viewBox="-1 0 19 19" xmlns="http://www.w3.org/2000/svg" class="cf-icon-svg"><path d="M16.417 9.583A7.917 7.917 0 1 1 8.5 1.666a7.917 7.917 0 0 1 7.917 7.917zM5.85 3.309a6.833 6.833 0 1 0 2.65-.534 6.787 6.787 0 0 0-2.65.534zm2.654 1.336A1.136 1.136 0 1 1 7.37 5.78a1.136 1.136 0 0 1 1.135-1.136zm.792 9.223V8.665a.792.792 0 1 0-1.583 0v5.203a.792.792 0 0 0 1.583 0z"/></svg>`;

const RIGHTARROW = `<svg height="800px" width="800px" version="1.1" id="_x32_" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" 
	 viewBox="0 0 512 512"  xml:space="preserve">
<style type="text/css">
	.st0{fill:#000000;}
</style>
<g>
	<path class="st0" d="M165.013,288.946h75.034c6.953,0,12.609,5.656,12.609,12.608v26.424c0,7.065,3.659,9.585,7.082,9.585
		c2.106,0,4.451-0.936,6.78-2.702l90.964-69.014c3.416-2.589,5.297-6.087,5.297-9.844c0-3.762-1.881-7.259-5.297-9.849
		l-90.964-69.014c-2.329-1.766-4.674-2.702-6.78-2.702c-3.424,0-7.082,2.519-7.082,9.584v26.425c0,6.952-5.656,12.608-12.609,12.608
		h-75.034c-8.707,0-15.79,7.085-15.79,15.788v34.313C149.223,281.862,156.305,288.946,165.013,288.946z"/>
	<path class="st0" d="M256,0C114.842,0,0.002,114.84,0.002,256S114.842,512,256,512c141.158,0,255.998-114.84,255.998-256
		S397.158,0,256,0z M256,66.785c104.334,0,189.216,84.879,189.216,189.215S360.334,445.215,256,445.215S66.783,360.336,66.783,256
		S151.667,66.785,256,66.785z"/>
</g>
</svg>`;

const LEFTARROW = `<svg height="800px" width="800px" version="1.1" id="_x32_" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" 
	 viewBox="0 0 512 512"  xml:space="preserve">
<style type="text/css">
	.st0{fill:#000000;}
</style>
<g>
	<path class="st0" d="M154.52,265.848l90.964,69.014c2.329,1.766,4.674,2.702,6.78,2.702c2.148,0,4.022-0.974,5.276-2.741
		c1.199-1.688,1.807-3.99,1.807-6.844v-26.424c0-6.952,5.656-12.608,12.607-12.608h75.036c8.705,0,15.788-7.085,15.788-15.788
		v-34.313c0-8.703-7.083-15.788-15.788-15.788h-75.036c-6.951,0-12.607-5.656-12.607-12.608v-26.425
		c0-7.065-3.659-9.584-7.082-9.584c-2.106,0-4.451,0.936-6.78,2.702l-90.964,69.014c-3.416,2.59-5.297,6.087-5.297,9.849
		C149.223,259.762,151.103,263.259,154.52,265.848z"/>
	<path class="st0" d="M256,0C114.842,0,0.002,114.84,0.002,256S114.842,512,256,512c141.158,0,255.998-114.84,255.998-256
		S397.158,0,256,0z M256,66.785c104.334,0,189.216,84.879,189.216,189.215S360.334,445.215,256,445.215S66.783,360.336,66.783,256
		S151.667,66.785,256,66.785z"/>
</g>
</svg>`;

let conteudoDoCard = "Esse é o conteúdo inicial [bnt1]";

/**
 * Buttons shown on the bot card (voice stage), matching the current state:
 * `Transmitir` while off the air, `Parar` while on it, and `Sair` whenever the
 * bot is in the room.
 */
const botoesDoCard = (): BotaoDeBot[] => {
  const lista: BotaoDeBot[] = [
    voz.video
      ? {
          action: "tv.parar",
          Icone: ICONE_PARAR,
          actionText: "Parar",
          styles: "background:#7f1d1d;color:#fff",
        }
      : {
          action: "tv.ligar",
          Icone: ICONE_TRANSMITIR,
          actionText: "Transmitir",
          styles: "background:#1f2937;color:#c7f277",
        },
  ];
  if (voz.canal)
    lista.push({
      action: "tv.sair",
      Icone: ICONE_SAIR,
      actionText: "Sair",
      styles: "background:#111827;color:#e5e7eb",
    });

  lista.push({
    texto: conteudoDoCard,
    actions: {
      bnt1: {
        action: "modal.text2",
        Icone: RIGHTARROW,
        actionText: "Avançar",
        styles: "background:#1f2937;color:#c7f277",
      },

      bnt2: {
        action: "modal.text1",
        Icone: LEFTARROW,
        actionText: "Voltar",
        styles: "background:#7f1d1d;color:#fff",
      },
    },
    Icone: POPUP,
  });
  return lista;
};

/** Pushes the current button list to the card (no-op before the gateway is ready). */
const atualizarBotoes = (): void => void bot.botoes(botoesDoCard());

/** Everything the chat and the card say when the TV goes on air. */
const mensagemNoAr = (sala: string): string =>
  `no ar em ${sala}: ${largura}×${altura} a ${quadrosPorSegundo} q/s, ` +
  `bipe de ${TOM_DO_BIPE} Hz — use !parar, !sair ou os botões do card`;

/** Replies shared by the text commands and the card buttons. */
const PAROU = "parei de transmitir (imagem e som; continuo na sala)";
const JA_PARADO = "eu já não estava transmitindo";
const SAIU = "saí da voz";
const FORA_DA_VOZ = "eu não estou na voz";

/** Joins the room (when needed), publishes the video and starts the media. */
async function porNoAr(alvo: string): Promise<string> {
  // Publish before joining: the first offer already carries the video, so the
  // join does not need a renegotiation in the middle of the SDP exchange.
  if (voz.video !== trackDeVideo) await voz.transmitir(trackDeVideo);
  const sala = voz.canal ?? (await voz.entrar(alvo)).code;
  // Media is already flowing when the first offer goes out: no black picture.
  comecarTransmissao();
  atualizarBotoes();
  return sala;
}

/** Takes picture and sound off the air; `true` when it was really on air. */
async function tirarDoAr(): Promise<boolean> {
  const estava = Boolean(voz.video);
  pararTransmissao();
  await voz.transmitir(null);
  atualizarBotoes();
  return estava;
}

/** Stops the media and leaves the room; `false` when it was not in voice. */
async function sairDaVoz(): Promise<boolean> {
  if (!voz.canal) {
    pararTransmissao();
    atualizarBotoes();
    return false;
  }
  pararTransmissao();
  await voz.transmitir(null);
  voz.sair();
  return true;
}

/** `!tv [SALA]` enters the voice room and starts publishing the pattern. */
bot.command(
  "tv",
  { descricao: "entra na voz e transmite imagem e som de teste" },
  async ({ mensagem, args, responder }) => {
    const alvo = args[0]?.toUpperCase() ?? mensagem.autorVoz?.code ?? CANAL;
    try {
      await responder(mensagemNoAr(await porNoAr(alvo)));
    } catch (erro) {
      // Uma entrada que falhou não pode deixar o bot achando que está no ar.
      if (!voz.canal) await voz.transmitir(null);
      pararTransmissao();
      atualizarBotoes();
      await responder(`não consegui transmitir: ${mensagemDe(erro)}`);
    }
  },
);

/** `!parar` takes the picture and the beep off the air, staying in the room. */
bot.command(
  "parar",
  { descricao: "para de transmitir áudio e vídeo" },
  async ({ responder }) => {
    await responder((await tirarDoAr()) ? PAROU : JA_PARADO);
  },
);

/** `!sair` stops transmitting and leaves the voice room. */
bot.command(
  "sair",
  { descricao: "para de transmitir e sai da voz" },
  async ({ responder }) => {
    await responder((await sairDaVoz()) ? SAIU : FORA_DA_VOZ);
  },
);

/** `!quadros` reports the generator: useful to prove the bot is still alive. */
bot.command(
  "quadros",
  { descricao: "quantos quadros já foram gerados" },
  async ({ responder }) => {
    const onde = voz.canal ?? "fora da voz";
    const estado = voz.video ? "transmitindo" : "parado";
    await responder(
      `${quadrosGerados} quadro(s) gerados em ${largura}×${altura}; ${onde}, ${estado}`,
    );
  },
);

// Losing the room (access revoked, `!sair`, reconnection) must not leave timers
// running forever: the media sources run only while there is a room.
bot.on("voice.left", ({ code, motivo }) => {
  pararTransmissao();
  atualizarBotoes();
  console.log(`[tv] saiu de ${code} (${motivo}); imagem e som parados`);
});

/**
 * Card buttons: the same actions as the text commands, without the prefix.
 * `autorVoz` tells where the clicker is, so `Transmitir` brings the TV to that
 * room; `sala` is the text channel used for the reply.
 */
bot.on("interaction.created", async ({ action, autor, sala, autorVoz }) => {
  const canal = sala ?? CANAL;
  console.log(`[tv] ${autor ?? "alguém"} clicou em ${action}`);
  try {
    if (action === "tv.ligar") {
      await bot.enviar(
        canal,
        mensagemNoAr(await porNoAr(autorVoz?.code ?? CANAL)),
      );
    } else if (action === "tv.parar") {
      await bot.enviar(canal, (await tirarDoAr()) ? PAROU : JA_PARADO);
    } else if (action === "tv.sair") {
      await bot.enviar(canal, (await sairDaVoz()) ? SAIU : FORA_DA_VOZ);
    }

    if (action === "modal.text1") {
      conteudoDoCard = "Esse é a página inicial [bnt1]";
      atualizarBotoes();
    }

    if (action === "modal.text2") {
      conteudoDoCard = "[bnt2] Esse é a página final";
      atualizarBotoes();
    }
  } catch (erro) {
    console.error(`[tv] clique em ${action} falhou: ${mensagemDe(erro)}`);
    try {
      await bot.enviar(canal, `não consegui: ${mensagemDe(erro)}`);
    } catch {
      // A reply failure is already in the log above; nothing else to do.
    }
  }
});

// A reconnect clears the room inside `Voz`: the card must not keep a stale `Sair`.
bot.aoMudarEstado(() => atualizarBotoes());

/** Logs messages so the operator can see the channel while testing the picture. */
bot.on("message.created", (mensagem) => {
  if (mensagem.autorBot) return;
  console.log(`${mensagem.autor}: ${mensagem.texto ?? "(sem texto)"}`);
});

// The card only exists inside the voice room, so the buttons are only reachable
// once the bot is there: join `VERTICE_CANAL` on startup. `!tv [SALA]` keeps
// working for a room picked by hand.
atualizarBotoes();
await bot.start();
console.log(
  `conectado como @${bot.bot?.usuario}; use !tv ou os botões do card para publicar ` +
    `o padrão ${largura}×${altura} a ${quadrosPorSegundo} q/s com bipe de ${TOM_DO_BIPE} Hz`,
);
try {
  const entrada = await voz.entrar(CANAL);
  console.log(
    `na voz em ${entrada.code} com ${entrada.peers.length} par(es); ` +
      "os botões Transmitir/Sair já estão no card",
  );
} catch (erro) {
  console.warn(
    `não entrei na voz em ${CANAL}: ${mensagemDe(erro)} — use !tv [SALA]`,
  );
}
atualizarBotoes();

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
for (const sinal of ["SIGINT", "SIGTERM"] as const)
  process.on(sinal, () => void encerrar());
