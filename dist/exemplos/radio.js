// Exemplo de voz: um bot que entra na sala de voz e toca um tom, como uma
// rádio de teste. É o menor uso real da malha — dois destes em salas diferentes
// já conversam entre si.
//
//   VERTICE_BOT_TOKEN=vtb_… VERTICE_URL=http://localhost:8080 node dist/exemplos/radio.js
//
// Ou ponha as variáveis num `.env` na raiz do pacote (modelo: `.env.example`).
// O painel precisa liberar o canal em "canais de voz" (aba Bots).
import "./ambiente.js";
import { Bot, Voz, criarTransporteWrtc, tocarTom } from "../src/index.js";
const token = process.env.VERTICE_BOT_TOKEN;
if (!token) {
    console.error("Falta VERTICE_BOT_TOKEN: defina no `.env` (raiz do pacote) ou no comando, " +
        "ex.: VERTICE_BOT_TOKEN=vtb_… npm run radio — o `vtb_…` vem do painel, aba Bots.");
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
// `@roamhq/wrtc` é carregado só aqui: sem voz, o bot nunca precisa dele.
const transporte = await criarTransporteWrtc();
// A fonte é do transporte; o tom alimenta a fonte e a track sai dela. Sem
// `track`, a `Voz` cria **outra** fonte e o bot publica silêncio: a track
// chega no par, mas sem áudio nenhum.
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
bot.on("message.created", (mensagem) => {
    if (mensagem.autorBot)
        return;
    console.log(`${mensagem.autor}: ${mensagem.texto ?? "(sem texto)"}`);
});
bot.command("entrar", { descricao: "entra na sala de voz e toca um tom" }, async ({ responder }) => {
    if (voz.canal)
        return void (await responder(`já estou em ${voz.canal}`));
    try {
        const entrada = await voz.entrar(CANAL);
        await responder(`no ar em ${entrada.nome} com ${entrada.peers.length} par(es)`);
    }
    catch (erro) {
        await responder(`não consegui entrar: ${erro instanceof Error ? erro.message : erro}`);
    }
});
bot.command("sair", { descricao: "sai da sala de voz" }, async ({ responder }) => {
    voz.sair();
    await responder("saí da voz");
});
bot.on("voice.peer.joined", ({ nome }) => console.log(`entrou ${nome}`));
await bot.start();
console.log(`conectado como @${bot.bot?.usuario}; use !entrar para ir ao ar`);
const encerrar = async () => {
    pararTom();
    voz.sair();
    await bot.stop();
    transporte.fechar();
    process.exit(0);
};
for (const sinal of ["SIGINT", "SIGTERM"])
    process.on(sinal, () => void encerrar());
//# sourceMappingURL=radio.js.map