// Audio + video example: a "TV" bot that publishes a generated test pattern and
// a beep once per second, so both the screen panel and the audio path can be
// checked without a browser sharing anything. The picture rides the same
// `video[0]` m-line the clients use for the screen and the beep goes on
// `audio[0]`; no server change is needed (the media is peer-to-peer WebRTC).
//
//   VERTICE_BOT_TOKEN=vtb_… VERTICE_URL=http://localhost:8080 node dist/examples/tv.js
//
// Or put the variables in a `.env` at the package root (template: `.env.example`).
// The panel must grant the voice channel (Bots tab).
//
// The bot joins `VERTICE_CHANNEL` on startup so its card — with the buttons
// `Transmitir`, `Parar` and `Sair` — shows up in the voice stage. The same
// actions exist as commands: `!tv [ROOM]` enters and starts transmitting
// picture and sound, `!parar` takes both off the air but stays in the room,
// `!sair` stops and leaves, `!quadros` reports how many frames were generated.
import "./ambience.js";
import { Bot, Voice, createWeriftTransport } from "../src/index.js";
import type { BotButton, AudioSource } from "../src/index.js";

const token = process.env.VERTICE_BOT_TOKEN;
if (!token) {
  console.error(
    "Missing VERTICE_BOT_TOKEN: set it in `.env` (package root) or on the command, " +
      "e.g. VERTICE_BOT_TOKEN=vtb_… npm run tv — the `vtb_…` comes from the panel, Bots tab.",
  );
  process.exit(1);
}

/** Reads a positive number from the environment, falling back to `fallback`. */
const numberFrom = (
  value: string | undefined,
  fallback: number,
  minimum: number,
): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= minimum ? parsed : fallback;
};

/** Rounds to an even number: I420 needs even width and height. */
const even = (value: number, minimum: number): number =>
  Math.max(minimum, Math.round(value / 2) * 2);

/** Turns any thrown value into a printable message. */
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const CHANNEL = process.env.VERTICE_CHANNEL ?? "PATIO";
// Small picture and few frames on purpose: the mesh sends the video once per
// peer, and a test pattern does not need cinema quality.
const width = even(numberFrom(process.env.VERTICE_VIDEO_WIDTH, 320, 16), 16);
const height = even(numberFrom(process.env.VERTICE_VIDEO_HEIGHT, 180, 16), 16);
const framesPerSecond = Math.min(
  30,
  numberFrom(process.env.VERTICE_VIDEO_FPS, 10, 1),
);

const bot = new Bot({
  token,
  baseUrl: process.env.VERTICE_URL ?? "http://localhost:8080",
  intents: ["MESSAGES"],
  log: (line) => console.log(`[${new Date().toISOString()}] ${line}`),
});

// `werift` is loaded only here: without voice, the bot never imports it.
const transport = await createWeriftTransport();
// The audio track is fed by `playBeep` below; without `track`, `Voice` would
// create its own source and the bot would publish silence.
const audioSource = transport.createAudioSource();
const voice = new Voice(bot, {
  transport,
  track: audioSource.createTrack(),
  // Logging the incoming tracks shows the mesh is alive.
  onTrackReceived: (peerId, track) => {
    const kind = (track as { kind?: string }).kind ?? "?";
    console.log(`[tv] received a ${kind} track from ${peerId}`);
  },
  log: (line) => console.log(`[voice] ${line}`),
});

/** One I420 colour (BT.601 limited range). */
interface ColorI420 {
  /** Luma: 16 is black, 235 is white. */
  y: number;
  /** Blue-difference chroma; 128 is neutral. */
  u: number;
  /** Red-difference chroma; 128 is neutral. */
  v: number;
}

/** The classic seven colour bars, left to right. */
const BARS: readonly ColorI420[] = [
  { y: 235, u: 128, v: 128 }, // white
  { y: 210, u: 16, v: 146 }, // yellow
  { y: 170, u: 166, v: 16 }, // cyan
  { y: 145, u: 54, v: 34 }, // green
  { y: 106, u: 202, v: 222 }, // magenta
  { y: 81, u: 90, v: 240 }, // red
  { y: 41, u: 240, v: 110 }, // blue
];

/** Black: the bottom strip, so the moving bar has contrast. */
const BLACK: ColorI420 = { y: 16, u: 128, v: 128 };

/**
 * Builds the static part of the pattern: colour bars on top, black strip at the
 * bottom. Chroma is written per 2×2 block, which is the I420 sampling.
 */
const createPattern = (): Uint8ClampedArray => {
  // I420: Y (width × height) + U and V (a quarter each) = 1.5 bytes per pixel.
  const frame = new Uint8ClampedArray(width * height * 1.5);
  const pixels = width * height;
  const halfWidth = width / 2;
  const halfHeight = height / 2;
  const stripStart = Math.floor(height * 0.75);
  for (let blockY = 0; blockY < halfHeight; blockY += 1) {
    const row = blockY * 2;
    for (let blockX = 0; blockX < halfWidth; blockX += 1) {
      const column = blockX * 2;
      const color =
        row >= stripStart
          ? BLACK
          : BARS[
              Math.min(
                BARS.length - 1,
                Math.floor((column * BARS.length) / width),
              )
            ]!;
      frame[row * width + column] = color.y;
      frame[row * width + column + 1] = color.y;
      frame[(row + 1) * width + column] = color.y;
      frame[(row + 1) * width + column + 1] = color.y;
      const index = blockY * halfWidth + blockX;
      frame[pixels + index] = color.u;
      frame[pixels + halfWidth * halfHeight + index] = color.v;
    }
  }
  return frame;
};

const pattern = createPattern();
const frame = new Uint8ClampedArray(pattern.length);
// Bar and step stay even so they never split a chroma block in half.
const barWidth = even(Math.round(width / 16), 2);
const limit = width - barWidth;
const step = Math.min(
  limit,
  even(Math.round(width / (framesPerSecond * 4)), 2),
);
let position = 0;
let framesGenerated = 0;

/**
 * Paints the moving marker over the pattern: a white bar with a black left edge
 * (the white shows up on the black strip, the black edge on the light bars).
 */
const paintBar = (): void => {
  for (let column = position; column < position + barWidth; column += 1) {
    const tone = column < position + 2 ? BLACK.y : 235;
    for (let row = 0; row < height; row += 1)
      frame[row * width + column] = tone;
  }
  // Neutral chroma on the 2×2 blocks the bar covers; without it the bars would
  // bleed their colour into the white marker.
  const pixels = width * height;
  const halfWidth = width / 2;
  const halfHeight = height / 2;
  for (let blockY = 0; blockY < halfHeight; blockY += 1) {
    for (
      let blockX = position / 2;
      blockX < (position + barWidth) / 2;
      blockX += 1
    ) {
      const index = blockY * halfWidth + blockX;
      frame[pixels + index] = 128;
      frame[pixels + halfWidth * halfHeight + index] = 128;
    }
  }
};

const videoSource = voice.videoSource;
const videoTrack = videoSource.createTrack();

/** Paints one frame, hands it to the source and advances the marker. */
const sendFrame = (): void => {
  frame.set(pattern);
  paintBar();
  videoSource.onFrame?.({ width, height, data: frame });
  framesGenerated += 1;
  position += step;
  if (position > limit) position = 0;
};

let painting: ReturnType<typeof setInterval> | null = null;

/** Starts feeding frames (idempotent). */
const startFrames = (): void => {
  if (painting) return;
  // One frame now: the panel already has something while the SDP is renegotiated.
  sendFrame();
  painting = setInterval(
    sendFrame,
    Math.max(1, Math.round(1000 / framesPerSecond)),
  );
  // Without `unref` the process would not exit while the picture runs.
  painting.unref?.();
};

/** Stops feeding frames; the track stays as it is. */
const stopFrames = (): void => {
  if (painting) clearInterval(painting);
  painting = null;
};

/** Audio source that accepts raw PCM blocks (the shape `RTCAudioSource` has). */
interface SourceWithPcm extends AudioSource {
  /** Pushes one PCM block into the source. */
  onData(data: {
    /** Interleaved signed 16-bit samples. */
    samples: Int16Array;
    /** Sample rate in Hz (48 kHz for the voice transport). */
    sampleRate: number;
    /** Bits per sample (16). */
    bitsPerSample: number;
    /** Number of channels (1 = mono). */
    channelCount: number;
    /** Frames in this block (480 at 48 kHz, i.e. 10 ms). */
    numberOfFrames: number;
  }): void;
}

/** The voice transport accepts blocks of 480 samples at 48 kHz (10 ms). */
const SAMPLES_PER_BLOCK = 480;
/** 12 blocks = 120 ms of beep at the start of every second. */
const BEEP_BLOCKS = 12;
const BLOCKS_PER_SECOND = 100;
const BEEP_TONE = numberFrom(process.env.VERTICE_VOICE_TONE, 1000, 20);

/**
 * Feeds the audio source with a short beep at the start of every second: it is
 * the audio counterpart of the moving bar — if the beep stops, audio stopped.
 *
 * @param source The transport source (`transport.createAudioSource()`).
 * @param frequency Beep frequency in Hz.
 * @param amplitude 0…1; anything above 0.5 starts to clip.
 * @returns A function that stops feeding (the source then sends silence).
 */
const playBeep = ({
  source,
  frequency = BEEP_TONE,
  amplitude = 0.15,
}: {
  source: AudioSource;
  frequency?: number;
  amplitude?: number;
}): (() => void) => {
  const withPcm = source as SourceWithPcm;
  const step = (2 * Math.PI * frequency) / 48_000;
  const limit = Math.max(0, Math.min(1, amplitude)) * 0x7fff;
  // 10 ms of fade at each end of the beep, so it does not click.
  const attack = SAMPLES_PER_BLOCK;
  const total = BEEP_BLOCKS * SAMPLES_PER_BLOCK;
  let phase = 0;
  let block = 0;
  let beepSample = 0;

  const timer = setInterval(() => {
    const samples = new Int16Array(SAMPLES_PER_BLOCK);
    if (block === 0) beepSample = 0;
    if (block < BEEP_BLOCKS) {
      for (let i = 0; i < SAMPLES_PER_BLOCK; i += 1) {
        const gain = Math.min(
          1,
          beepSample / attack,
          (total - 1 - beepSample) / attack,
        );
        samples[i] = Math.round(Math.sin(phase) * limit * Math.max(0, gain));
        phase += step;
        if (phase > 2 * Math.PI) phase -= 2 * Math.PI;
        beepSample += 1;
      }
    }
    withPcm.onData({
      samples,
      sampleRate: 48_000,
      bitsPerSample: 16,
      channelCount: 1,
      numberOfFrames: SAMPLES_PER_BLOCK,
    });
    block = (block + 1) % BLOCKS_PER_SECOND;
  }, 10);
  // Without `unref` the process would not exit while the beep loop runs.
  timer.unref?.();
  return () => clearInterval(timer);
};

let beeping: (() => void) | null = null;

/** Starts the beep loop (idempotent). */
const startBeep = (): void => {
  beeping ??= playBeep({ source: audioSource });
};

/** Stops the beep loop; the audio track stays, now sending silence. */
const stopBeep = (): void => {
  beeping?.();
  beeping = null;
};

/** Starts picture and sound together. */
const startBroadcast = (): void => {
  startFrames();
  startBeep();
};

/** Stops picture and sound; the tracks stay published, now silent. */
const stopBroadcast = (): void => {
  stopFrames();
  stopBeep();
};

/** Card icons (inline SVG, sanitised by the client before becoming DOM). */
const ICON_BROADCAST =
  '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>';
const ICON_STOP = '<svg viewBox="0 0 24 24"><path d="M6 6h12v12H6z"/></svg>';
const ICON_LEAVE =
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

let cardContent = "This is the first page [bnt1]";

/**
 * Buttons shown on the bot card (voice stage), matching the current state:
 * `Transmitir` while off the air, `Parar` while on it, and `Sair` whenever the
 * bot is in the room.
 */
const cardButtons = (): BotButton[] => {
  const list: BotButton[] = [
    voice.video
      ? {
          action: "tv.parar",
          icon: ICON_STOP,
          actionText: "Parar",
          styles: "background:#7f1d1d;color:#fff",
        }
      : {
          action: "tv.ligar",
          icon: ICON_BROADCAST,
          actionText: "Transmitir",
          styles: "background:#1f2937;color:#c7f277",
        },
  ];
  if (voice.channel)
    list.push({
      action: "tv.sair",
      icon: ICON_LEAVE,
      actionText: "Sair",
      styles: "background:#111827;color:#e5e7eb",
    });

  list.push({
    text: cardContent,
    actions: {
      bnt1: {
        action: "modal.text2",
        icon: RIGHTARROW,
        actionText: "Avançar",
        styles: "background:#1f2937;color:#c7f277",
      },

      bnt2: {
        action: "modal.text1",
        icon: LEFTARROW,
        actionText: "Voltar",
        styles: "background:#7f1d1d;color:#fff",
      },
    },
    icon: POPUP,
  });
  return list;
};

/** Pushes the current button list to the card (no-op before the gateway is ready). */
const updateButtons = (): void => void bot.buttons(cardButtons());

/** Everything the chat and the card say when the TV goes on air. */
const onAirMessage = (room: string): string =>
  `on air in ${room}: ${width}×${height} at ${framesPerSecond} fps, ` +
  `beep at ${BEEP_TONE} Hz — use !parar, !sair or the card buttons`;

/** Replies shared by the text commands and the card buttons. */
const STOPPED = "stopped transmitting (picture and sound; still in the room)";
const ALREADY_STOPPED = "I was not transmitting already";
const LEFT = "left voice";
const NOT_IN_VOICE = "I am not in voice";

/** Joins the room (when needed), publishes the video and starts the media. */
async function goOnAir(target: string): Promise<string> {
  // Publish before joining: the first offer already carries the video, so the
  // join does not need a renegotiation in the middle of the SDP exchange.
  if (voice.video !== videoTrack) await voice.publish(videoTrack);
  const room = voice.channel ?? (await voice.join(target)).code;
  // Media is already flowing when the first offer goes out: no black picture.
  startBroadcast();
  updateButtons();
  return room;
}

/** Takes picture and sound off the air; `true` when it was really on air. */
async function takeOffAir(): Promise<boolean> {
  const was = Boolean(voice.video);
  stopBroadcast();
  await voice.publish(null);
  updateButtons();
  return was;
}

/** Stops the media and leaves the room; `false` when it was not in voice. */
async function leaveVoice(): Promise<boolean> {
  if (!voice.channel) {
    stopBroadcast();
    updateButtons();
    return false;
  }
  stopBroadcast();
  await voice.publish(null);
  voice.leave();
  return true;
}

/** `!tv [ROOM]` enters the voice room and starts publishing the pattern. */
bot.command(
  "tv",
  { description: "joins voice and broadcasts a test picture and sound" },
  async ({ message, args, reply }) => {
    const target = args[0]?.toUpperCase() ?? message.authorVoice?.code ?? CHANNEL;
    try {
      await reply(onAirMessage(await goOnAir(target)));
    } catch (error) {
      // A failed join must not leave the bot believing it is on air.
      if (!voice.channel) await voice.publish(null);
      stopBroadcast();
      updateButtons();
      await reply(`could not broadcast: ${messageOf(error)}`);
    }
  },
);

/** `!parar` takes the picture and the beep off the air, staying in the room. */
bot.command(
  "parar",
  { description: "stops broadcasting audio and video" },
  async ({ reply }) => {
    await reply((await takeOffAir()) ? STOPPED : ALREADY_STOPPED);
  },
);

/** `!sair` stops transmitting and leaves the voice room. */
bot.command(
  "sair",
  { description: "stops broadcasting and leaves voice" },
  async ({ reply }) => {
    await reply((await leaveVoice()) ? LEFT : NOT_IN_VOICE);
  },
);

/** `!quadros` reports the generator: useful to prove the bot is still alive. */
bot.command(
  "quadros",
  { description: "how many frames were generated so far" },
  async ({ reply }) => {
    const where = voice.channel ?? "out of voice";
    const state = voice.video ? "broadcasting" : "stopped";
    await reply(
      `${framesGenerated} frame(s) generated at ${width}×${height}; ${where}, ${state}`,
    );
  },
);

// Losing the room (access revoked, `!sair`, reconnection) must not leave timers
// running forever: the media sources run only while there is a room.
bot.on("voice.left", ({ code, reason }) => {
  stopBroadcast();
  updateButtons();
  console.log(`[tv] left ${code} (${reason}); picture and sound stopped`);
});

/**
 * Card buttons: the same actions as the text commands, without the prefix.
 * `authorVoice` tells where the clicker is, so `Transmitir` brings the TV to that
 * room; `room` is the text channel used for the reply.
 */
bot.on("interaction.created", async ({ action, author, room, authorVoice }) => {
  const channel = room ?? CHANNEL;
  console.log(`[tv] ${author ?? "someone"} clicked ${action}`);
  try {
    if (action === "tv.ligar") {
      await bot.send(
        channel,
        onAirMessage(await goOnAir(authorVoice?.code ?? CHANNEL)),
      );
    } else if (action === "tv.parar") {
      await bot.send(channel, (await takeOffAir()) ? STOPPED : ALREADY_STOPPED);
    } else if (action === "tv.sair") {
      await bot.send(channel, (await leaveVoice()) ? LEFT : NOT_IN_VOICE);
    }

    if (action === "modal.text1") {
      cardContent = "This is the first page [bnt1]";
      updateButtons();
    }

    if (action === "modal.text2") {
      cardContent = "[bnt2] This is the last page";
      updateButtons();
    }
  } catch (error) {
    console.error(`[tv] click on ${action} failed: ${messageOf(error)}`);
    try {
      await bot.send(channel, `I could not do it: ${messageOf(error)}`);
    } catch {
      // A reply failure is already in the log above; nothing else to do.
    }
  }
});

// A reconnect clears the room inside `Voice`: the card must not keep a stale `Sair`.
bot.onStateChange(() => updateButtons());

/** Logs messages so the operator can see the channel while testing the picture. */
bot.on("message.created", (message) => {
  if (message.authorIsBot) return;
  console.log(`${message.author}: ${message.text ?? "(no text)"}`);
});

// The card only exists inside the voice room, so the buttons are only reachable
// once the bot is there: join `VERTICE_CHANNEL` on startup. `!tv [ROOM]` keeps
// working for a room picked by hand.
updateButtons();
await bot.start();
console.log(
  `connected as @${bot.bot?.username}; use !tv or the card buttons to publish ` +
    `the ${width}×${height} pattern at ${framesPerSecond} fps with a ${BEEP_TONE} Hz beep`,
);
try {
  const entry = await voice.join(CHANNEL);
  console.log(
    `in voice at ${entry.code} with ${entry.peers.length} peer(s); ` +
      "the Transmitir/Sair buttons are already on the card",
  );
} catch (error) {
  console.warn(
    `did not join voice at ${CHANNEL}: ${messageOf(error)} — use !tv [ROOM]`,
  );
}
updateButtons();

/** Stops the media, leaves the room, closes the gateway and the transport. */
const shutdown = async () => {
  stopBroadcast();
  if (voice.channel) {
    await voice.publish(null);
    voice.leave();
  }
  await bot.stop();
  transport.close();
  process.exit(0);
};
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => void shutdown());
