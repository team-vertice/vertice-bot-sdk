// Voice example: a bot that joins a voice room and plays a tone, like a test
// radio station. It is the smallest real use of the mesh — two of these in
// different rooms already talk to each other.
//
//   VERTICE_BOT_TOKEN=vtb_… VERTICE_URL=http://localhost:8080 node dist/examples/radio.js
//
// Or put the variables in a `.env` at the package root (template: `.env.example`).
// The panel must grant the channel under "voice channels" (Bots tab).
import "./ambience.js";
import { Bot, Voice, createWeriftTransport, playTone } from "../src/index.js";

const token = process.env.VERTICE_BOT_TOKEN;
if (!token) {
  console.error(
    "Missing VERTICE_BOT_TOKEN: set it in `.env` (package root) or on the command, " +
      "e.g. VERTICE_BOT_TOKEN=vtb_… npm run radio — the `vtb_…` comes from the panel, Bots tab.",
  );
  process.exit(1);
}

const CHANNEL = process.env.VERTICE_CHANNEL ?? "PATIO";
const FREQUENCY = Number(process.env.VERTICE_VOICE_TONE ?? 440);

const bot = new Bot({
  token,
  baseUrl: process.env.VERTICE_URL ?? "http://localhost:8080",
  intents: ["MESSAGES"],
  log: (line) => console.log(`[${new Date().toISOString()}] ${line}`),
});

// `werift` is loaded only here: without voice, the bot never imports it.
const transport = await createWeriftTransport();
// The source belongs to the transport; the tone feeds the source and the track
// comes out of it. Without `track`, `Voice` creates **another** source and the bot
// publishes silence: the track reaches the peer, but with no audio at all.
const source = transport.createAudioSource();
const voice = new Voice(bot, {
  transport,
  track: source.createTrack(),
  log: (line) => console.log(`[voice] ${line}`),
});
const stopTone = playTone({
  source,
  frequency: FREQUENCY,
  amplitude: 0.15,
});

/** Logs messages so the operator can see the channel while testing voice. */
bot.on("message.created", (message) => {
  if (message.authorIsBot) return;
  console.log(`${message.author}: ${message.text ?? "(no text)"}`);
});

/**
 * `!entrar` joins the voice room and starts publishing the tone. `!entrar ROOM`
 * picks a room; without an argument it joins the room the caller is already in
 * (`authorVoice` comes in the message event), falling back to `VERTICE_CHANNEL`.
 */
bot.command(
  "entrar",
  { description: "joins the voice room and plays a tone" },
  async ({ message, args, reply }) => {
    if (voice.channel) return void (await reply(`already in ${voice.channel}`));
    const destination =
      args[0]?.toUpperCase() ?? message.authorVoice?.code ?? CHANNEL;
    try {
      const entry = await voice.join(destination);
      await reply(`on air in ${entry.name} with ${entry.peers.length} peer(s)`);
    } catch (error) {
      await reply(
        `could not join: ${error instanceof Error ? error.message : error}`,
      );
    }
  },
);

/** `!sair` leaves the voice room. */
bot.command(
  "sair",
  { description: "leaves the voice room" },
  async ({ reply }) => {
    voice.leave();
    await reply("left voice");
  },
);

/** Logs peers as they join the room. */
bot.on("voice.peer.joined", ({ name }) => console.log(`${name} joined`));

await bot.start();
console.log(`connected as @${bot.bot?.username}; use !entrar to go on air`);

/** Stops the tone, leaves the room, closes the gateway and the transport. */
const shutdown = async () => {
  stopTone();
  voice.leave();
  await bot.stop();
  transport.close();
  process.exit(0);
};
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => void shutdown());
