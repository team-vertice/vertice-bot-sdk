// Example: the bot posts a voice note to the chat.
//
//   VERTICE_BOT_TOKEN=vtb_… VERTICE_URL=http://localhost:8080 node dist/exemplos/recado.js
//
// Or put the variables in a `.env` at the package root (template: `.env.example`).
// The audio is generated on the fly (`wavDeTom`) so the example needs no file;
// swapping it for `readFile("recado.ogg")` is the same `enviarVoz` call.
import "./ambiente.js";
import { Bot, wavDeTom } from "../src/index.js";

const token = process.env.VERTICE_BOT_TOKEN;
if (!token) {
  console.error(
    "Falta VERTICE_BOT_TOKEN: defina no `.env` (raiz do pacote) ou no comando, " +
      "ex.: VERTICE_BOT_TOKEN=vtb_… npm run recado — o `vtb_…` vem do painel, aba Bots.",
  );
  process.exit(1);
}

const CANAL = process.env.VERTICE_CANAL ?? "PATIO";

const bot = new Bot({
  token,
  baseUrl: process.env.VERTICE_URL ?? "http://localhost:8080",
  intents: ["MESSAGES"],
  log: (linha) => console.log(`[${new Date().toISOString()}] ${linha}`),
});

/** `!recado` generates a one-second tone and uploads it as a voice message. */
bot.command("recado", { descricao: "manda um recado de voz (tom de 1 s)" }, async ({ responder }) => {
  // The frequency changes with the text length only so each note sounds different.
  const texto = "recado";
  const wav = wavDeTom({
    segundos: 1,
    frequencia: 330 + (texto.length % 6) * 55,
    amplitude: 0.18,
  });
  const mensagem = await bot.enviarVoz(CANAL, wav, { nome: "recado.wav" });
  console.log(`recado enviado: ${mensagem.id} (${mensagem.arquivo?.tamanho} bytes)`);
  if (!mensagem.arquivo) await responder("o recado saiu sem arquivo — confira o painel");
});

/** Logs what arrives in the channel, for operator feedback. */
bot.on("message.created", (mensagem) => {
  if (mensagem.autorBot) return;
  console.log(`${mensagem.autor}: ${mensagem.texto ?? `(${mensagem.tipo})`}`);
});

await bot.start();
console.log(`conectado como @${bot.bot?.usuario}; use !recado no canal ${CANAL}`);

// Close the gateway on Ctrl-C / SIGTERM instead of leaving the socket open.
for (const sinal of ["SIGINT", "SIGTERM"] as const)
  process.on(sinal, () => void bot.stop().finally(() => process.exit(0)));
