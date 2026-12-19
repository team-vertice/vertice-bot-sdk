// Minimal example: a bot that repeats what it hears, without answering itself.
//
//   VERTICE_BOT_TOKEN=vtb_… VERTICE_URL=http://localhost:8080 node dist/examples/echo.js
//
// Or put the variables in a `.env` at the package root (template: `.env.example`):
// the example loads that file on its own. The token comes from the admin panel
// (Bots tab) and is shown only once.
import "./ambience.js";
import { Bot } from "../src/index.js";

const token = process.env.VERTICE_BOT_TOKEN;
if (!token) {
  console.error(
    "Missing VERTICE_BOT_TOKEN: set it in `.env` (package root) or on the command, " +
      "e.g. VERTICE_BOT_TOKEN=vtb_… npm run echo — the `vtb_…` comes from the panel, Bots tab.",
  );
  process.exit(1);
}

const bot = new Bot({
  token,
  baseUrl: process.env.VERTICE_URL ?? "http://localhost:8080",
  intents: ["MESSAGES"],
  log: (line) => console.log(`[${new Date().toISOString()}] ${line}`),
});

/** Prints who the bot is and which channels it is actually listening to. */
bot.on("ready", (data) => {
  console.log(`ready: @${data.bot.username}, listening to ${data.listening.join(", ") || "nothing"}`);
});

/** Logs every message that is not the bot's own. */
bot.on("message.created", (message) => {
  // Without this filter the bot would talk to itself forever.
  if (message.authorIsBot) return;
  console.log(`${message.author}: ${message.text ?? "(no text)"}`);
});

// `!echo <text>` returns the text; `!ping` answers pong.
// Being called as `@echo` also counts — even in a channel with a prefix.
/** `!ping` → `pong`. */
bot.command("ping", { description: "answers pong" }, async ({ reply }) => {
  await reply("pong");
});

/** Answers when someone calls the bot with `@login`/`@display`. */
bot.on("mention", async (message) => {
  if (message.authorIsBot) return;
  await bot.send(message.room ?? "PATIO", `you called me, ${message.author}?`);
});

/** `!echo <text>` repeats whatever came after the command. */
bot.command("echo", { description: "repeats whatever came after the command" }, async ({ rest, reply }) => {
  await reply(rest || "(nothing to repeat)");
});

await bot.start();
console.log(`connected as @${bot.bot?.username}`);

// Close the gateway on Ctrl-C / SIGTERM instead of leaving the socket open.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void bot.stop().finally(() => process.exit(0));
  });
}
