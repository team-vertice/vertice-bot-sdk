// Minimal example: a bot that repeats what it hears, without answering itself.
//
//   VERTICE_BOT_TOKEN=vtb_… VERTICE_URL=http://localhost:8080 node dist/exemplos/eco.js
//
// Or put the variables in a `.env` at the package root (template: `.env.example`):
// the example loads that file on its own. The token comes from the admin panel
// (Bots tab) and is shown only once.
import "./ambiente.js";
import { Bot } from "../src/index.js";

const token = process.env.VERTICE_BOT_TOKEN;
if (!token) {
  console.error(
    "Falta VERTICE_BOT_TOKEN: defina no `.env` (raiz do pacote) ou no comando, " +
      "ex.: VERTICE_BOT_TOKEN=vtb_… npm run eco — o `vtb_…` vem do painel, aba Bots.",
  );
  process.exit(1);
}

const bot = new Bot({
  token,
  baseUrl: process.env.VERTICE_URL ?? "http://localhost:8080",
  intents: ["MESSAGES"],
  log: (linha) => console.log(`[${new Date().toISOString()}] ${linha}`),
});

/** Prints who the bot is and which channels it is actually listening to. */
bot.on("ready", (dados) => {
  console.log(`pronto: @${dados.bot.usuario}, ouvindo ${dados.ouvindo.join(", ") || "nada"}`);
});

/** Logs every message that is not the bot's own. */
bot.on("message.created", (mensagem) => {
  // Without this filter the bot would talk to itself forever.
  if (mensagem.autorBot) return;
  console.log(`${mensagem.autor}: ${mensagem.texto ?? "(sem texto)"}`);
});

// `!eco <texto>` returns the text; `!ping` answers pong.
// Being called as `@eco` also counts — even in a channel with a prefix.
/** `!ping` → `pong`. */
bot.command("ping", { descricao: "responde pong" }, async ({ responder }) => {
  await responder("pong");
});

/** Answers when someone calls the bot with `@login`/`@display`. */
bot.on("mention", async (mensagem) => {
  if (mensagem.autorBot) return;
  await bot.enviar(mensagem.sala ?? "PATIO", `me chamou, ${mensagem.autor}?`);
});

/** `!eco <texto>` repeats whatever came after the command. */
bot.command("eco", { descricao: "repete o que veio depois do comando" }, async ({ resto, responder }) => {
  await responder(resto || "(nada para repetir)");
});

await bot.start();
console.log(`conectado como @${bot.bot?.usuario}`);

// Close the gateway on Ctrl-C / SIGTERM instead of leaving the socket open.
for (const sinal of ["SIGINT", "SIGTERM"] as const) {
  process.on(sinal, () => {
    void bot.stop().finally(() => process.exit(0));
  });
}
