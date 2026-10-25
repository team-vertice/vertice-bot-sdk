// Exemplo mínimo: um bot que repete o que ouve, sem responder a si mesmo.
//
//   VERTICE_BOT_TOKEN=vtb_… VERTICE_URL=http://localhost:8080 node dist/exemplos/eco.js
//
// Ou ponha as variáveis num `.env` na raiz do pacote (modelo: `.env.example`):
// o exemplo carrega o arquivo sozinho. O token sai do painel administrativo
// (aba Bots) e aparece uma única vez.
import "./ambiente.js";
import { Bot } from "../src/index.js";
const token = process.env.VERTICE_BOT_TOKEN;
if (!token) {
    console.error("Falta VERTICE_BOT_TOKEN: defina no `.env` (raiz do pacote) ou no comando, " +
        "ex.: VERTICE_BOT_TOKEN=vtb_… npm run eco — o `vtb_…` vem do painel, aba Bots.");
    process.exit(1);
}
const bot = new Bot({
    token,
    baseUrl: process.env.VERTICE_URL ?? "http://localhost:8080",
    intents: ["MESSAGES"],
    log: (linha) => console.log(`[${new Date().toISOString()}] ${linha}`),
});
bot.on("ready", (dados) => {
    console.log(`pronto: @${dados.bot.usuario}, ouvindo ${dados.ouvindo.join(", ") || "nada"}`);
});
bot.on("message.created", (mensagem) => {
    // Sem este filtro o bot conversaria consigo mesmo para sempre.
    if (mensagem.autorBot)
        return;
    console.log(`${mensagem.autor}: ${mensagem.texto ?? "(sem texto)"}`);
});
// `!eco <texto>` devolve o texto; `!ping` responde pong.
// Ser chamado com `@eco` também conta — vale até em canal com prefixo.
bot.command("ping", { descricao: "responde pong" }, async ({ responder }) => {
    await responder("pong");
});
bot.on("mention", async (mensagem) => {
    if (mensagem.autorBot)
        return;
    await bot.enviar(mensagem.sala ?? "PATIO", `me chamou, ${mensagem.autor}?`);
});
bot.command("eco", { descricao: "repete o que veio depois do comando" }, async ({ resto, responder }) => {
    await responder(resto || "(nada para repetir)");
});
await bot.start();
console.log(`conectado como @${bot.bot?.usuario}`);
for (const sinal of ["SIGINT", "SIGTERM"]) {
    process.on(sinal, () => {
        void bot.stop().finally(() => process.exit(0));
    });
}
//# sourceMappingURL=eco.js.map