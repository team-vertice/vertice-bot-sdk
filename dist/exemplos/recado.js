// Exemplo: o bot manda um recado de voz no chat.
//
//   VERTICE_BOT_TOKEN=vtb_… VERTICE_URL=http://localhost:8080 node dist/exemplos/recado.js
//
// Ou ponha as variáveis num `.env` na raiz do pacote (modelo: `.env.example`).
// O áudio é gerado na hora (`wavDeTom`) para o exemplo não precisar de arquivo;
// trocar por `readFile("recado.ogg")` é a mesma chamada `enviarVoz`.
import "./ambiente.js";
import { Bot, wavDeTom } from "../src/index.js";
const token = process.env.VERTICE_BOT_TOKEN;
if (!token) {
    console.error("Falta VERTICE_BOT_TOKEN: defina no `.env` (raiz do pacote) ou no comando, " +
        "ex.: VERTICE_BOT_TOKEN=vtb_… npm run recado — o `vtb_…` vem do painel, aba Bots.");
    process.exit(1);
}
const CANAL = process.env.VERTICE_CANAL ?? "PATIO";
const bot = new Bot({
    token,
    baseUrl: process.env.VERTICE_URL ?? "http://localhost:8080",
    intents: ["MESSAGES"],
    log: (linha) => console.log(`[${new Date().toISOString()}] ${linha}`),
});
bot.command("recado", { descricao: "manda um recado de voz (tom de 1 s)" }, async ({ responder }) => {
    // Frequência muda com o tamanho do texto só para cada recado soar diferente.
    const texto = "recado";
    const wav = wavDeTom({
        segundos: 1,
        frequencia: 330 + (texto.length % 6) * 55,
        amplitude: 0.18,
    });
    const mensagem = await bot.enviarVoz(CANAL, wav, { nome: "recado.wav" });
    console.log(`recado enviado: ${mensagem.id} (${mensagem.arquivo?.tamanho} bytes)`);
    if (!mensagem.arquivo)
        await responder("o recado saiu sem arquivo — confira o painel");
});
bot.on("message.created", (mensagem) => {
    if (mensagem.autorBot)
        return;
    console.log(`${mensagem.autor}: ${mensagem.texto ?? `(${mensagem.tipo})`}`);
});
await bot.start();
console.log(`conectado como @${bot.bot?.usuario}; use !recado no canal ${CANAL}`);
for (const sinal of ["SIGINT", "SIGTERM"])
    process.on(sinal, () => void bot.stop().finally(() => process.exit(0)));
//# sourceMappingURL=recado.js.map