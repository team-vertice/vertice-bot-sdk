// Example: the bot posts a voice note to the chat.
//
//   VERTICE_BOT_TOKEN=vtb_… VERTICE_URL=http://localhost:8080 node dist/examples/message.js
//
// Or put the variables in a `.env` at the package root (template: `.env.example`).
// The audio is generated on the fly (`toneWav`) so the example needs no file;
// swapping it for `readFile("recado.ogg")` is the same `sendVoice` call.
import "./ambience.js";
import { Bot, toneWav } from "../src/index.js";

const token = process.env.VERTICE_BOT_TOKEN;
if (!token) {
  console.error(
    "Missing VERTICE_BOT_TOKEN: set it in `.env` (package root) or on the command, " +
      "e.g. VERTICE_BOT_TOKEN=vtb_… npm run message — the `vtb_…` comes from the panel, Bots tab.",
  );
  process.exit(1);
}

const CHANNEL = process.env.VERTICE_CHANNEL ?? "PATIO";

const bot = new Bot({
  token,
  baseUrl: process.env.VERTICE_URL ?? "http://localhost:8080",
  intents: ["MESSAGES"],
  log: (line) => console.log(`[${new Date().toISOString()}] ${line}`),
});

/** `!recado` generates a one-second tone and uploads it as a voice message. */
bot.command(
  "recado",
  { description: "sends a voice note (1 s tone)" },
  async ({ reply }) => {
    // The frequency changes with the text length only so each note sounds different.
    const text = "recado";
    const wav = toneWav({
      seconds: 1,
      frequency: 330 + (text.length % 6) * 55,
      amplitude: 0.18,
    });
    const message = await bot.sendVoice(CHANNEL, wav, { name: "recado.wav" });
    console.log(
      `voice note sent: ${message.id} (${message.attachment?.size ?? 0} bytes)`,
    );
    if (!message.attachment)
      await reply("the voice note went out without a file — check the panel");
  },
);

/** Logs what arrives in the channel, for operator feedback. */
bot.on("message.created", (message) => {
  if (message.authorIsBot) return;
  console.log(`${message.author}: ${message.text ?? `(${message.kind})`}`);
});

await bot.start();
console.log(
  `connected as @${bot.bot?.username}; use !recado in channel ${CHANNEL}`,
);

// Close the gateway on Ctrl-C / SIGTERM instead of leaving the socket open.
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => void bot.stop().finally(() => process.exit(0)));
