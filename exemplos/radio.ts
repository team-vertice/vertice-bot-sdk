// Voice example: a bot that joins a voice room and plays a tone, like a test
// radio station. It is the smallest real use of the mesh — two of these in
// different rooms already talk to each other.
//
//   VERTICE_BOT_TOKEN=vtb_… VERTICE_URL=http://localhost:8080 node dist/exemplos/radio.js
//
// Or put the variables in a `.env` at the package root (template: `.env.example`).
// The panel must grant the channel under "voice channels" (Bots tab).
import "./ambiente.js";
import { Bot, Voz, criarTransporteWrtc, tocarTom } from "../src/index.js";

const token = process.env.VERTICE_BOT_TOKEN;
if (!token) {
  console.error(
    "Falta VERTICE_BOT_TOKEN: defina no `.env` (raiz do pacote) ou no comando, " +
      "ex.: VERTICE_BOT_TOKEN=vtb_… npm run radio — o `vtb_…` vem do painel, aba Bots.",
  );
  process.exit(1);
}

const CANAL = process.env.VERTICE_CANAL ?? "PATIO";
const FREQUENCIA = Number(process.env.VERTICE_TOM ?? 440);

const bot = new Bot({
  token,
  baseUrl: process.env.VERTICE_URL ?? "http://localhost:8080",
  intents: ["MESSAGES"],
  log: (linha) => console.log(`[${new Date().toISOString()}] ${linha}`),
});

// `@roamhq/wrtc` is loaded only here: without voice, the bot never needs it.
const transporte = await criarTransporteWrtc();
// The source belongs to the transport; the tone feeds the source and the track
// comes out of it. Without `track`, `Voz` creates **another** source and the bot
// publishes silence: the track reaches the peer, but with no audio at all.
const fonte = transporte.criarFonteDeAudio();
const voz = new Voz(bot, {
  transporte,
  track: fonte.createTrack(),
  log: (linha) => console.log(`[voz] ${linha}`),
});
const pararTom = tocarTom({
  fonte,
  frequencia: FREQUENCIA,
  amplitude: 0.15,
});

/** Logs messages so the operator can see the channel while testing voice. */
bot.on("message.created", (mensagem) => {
  if (mensagem.autorBot) return;
  console.log(`${mensagem.autor}: ${mensagem.texto ?? "(sem texto)"}`);
});

/**
 * `!entrar` joins the voice room and starts publishing the tone. `!entrar SALA`
 * picks a room; without an argument it joins the room the caller is already in
 * (`autorVoz` comes in the message event), falling back to `VERTICE_CANAL`.
 */
bot.command("entrar", { descricao: "entra na sala de voz e toca um tom" }, async ({ mensagem, args, responder }) => {
  if (voz.canal) return void (await responder(`já estou em ${voz.canal}`));
  const destino = args[0]?.toUpperCase() ?? mensagem.autorVoz?.code ?? CANAL;
  try {
    const entrada = await voz.entrar(destino);
    await responder(
      `no ar em ${entrada.nome} com ${entrada.peers.length} par(es)`,
    );
  } catch (erro) {
    await responder(`não consegui entrar: ${erro instanceof Error ? erro.message : erro}`);
  }
});

/** `!sair` leaves the voice room. */
bot.command("sair", { descricao: "sai da sala de voz" }, async ({ responder }) => {
  voz.sair();
  await responder("saí da voz");
});

/** Logs peers as they join the room. */
bot.on("voice.peer.joined", ({ nome }) => console.log(`entrou ${nome}`));

await bot.start();
console.log(`conectado como @${bot.bot?.usuario}; use !entrar para ir ao ar`);

/** Stops the tone, leaves the room, closes the gateway and the transport. */
const encerrar = async () => {
  pararTom();
  voz.sair();
  await bot.stop();
  transporte.fechar();
  process.exit(0);
};
for (const sinal of ["SIGINT", "SIGTERM"] as const) process.on(sinal, () => void encerrar());
