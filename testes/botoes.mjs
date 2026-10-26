// Botões no card do bot: um bot anuncia o array, uma pessoa (socket comum, como
// o cliente) recebe em `peer-joined` e clica; o clique chega ao bot como
// `interaction.created`, e trocar a lista pelo SDK avisa a sala.
//
//   node testes/botoes.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Bot, Voz, criarTransporteWrtc } from "../dist/src/index.js";

const raiz =
  process.env.VERTICE_SERVIDOR ??
  new URL("../../discord2/", import.meta.url).pathname;
const pasta = mkdtempSync(join(tmpdir(), "sdk-botoes-"));
process.env.VERTICE_CHAT_DADOS = pasta;
process.env.VERTICE_AUTH = "servidor";
process.env.VERTICE_JWT_SEGREDO = "segredo-de-teste-com-mais-de-32-caracteres";
process.env.VERTICE_ADMIN_PORT = "0";
process.env.VERTICE_ADMIN_SENHA = "senha-do-painel-123";
delete process.env.DATABASE_URL;
delete process.env.VERTICE_CHAT_S3_ENDPOINT;

const { startVerticeServer } = await import(join(raiz, "server/server.js"));
const servidor = await startVerticeServer({ port: 0, chat: { dados: pasta } });
const baseUrl = `http://127.0.0.1:${servidor.port}`;
const basic = `Basic ${Buffer.from("admin:senha-do-painel-123").toString("base64")}`;

const verificacoes = [];
const checar = (nome, ok, detalhe = "") => {
  verificacoes.push(ok);
  console.log(`${ok ? "✔" : "✖"} ${nome}${detalhe ? ` — ${detalhe}` : ""}`);
};

async function esperar(teste, ms, descricao) {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    const achado = teste();
    if (achado) return achado;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`não chegou: ${descricao}`);
}

/** A "pessoa": um socket comum, como o cliente do navegador. */
async function entrarComoPessoa() {
  const recebidas = [];
  const ws = new WebSocket(`ws://127.0.0.1:${servidor.port}`);
  ws.addEventListener("message", (evento) => recebidas.push(JSON.parse(String(evento.data))));
  await new Promise((r) => ws.addEventListener("open", () => r(), { once: true }));
  const enviar = (mensagem) => ws.send(JSON.stringify(mensagem));
  enviar({ type: "cliente", protocolo: 1, versao: "teste" });
  await esperar(() => recebidas.some((m) => m.type === "session"), 5000, "session");
  enviar({ type: "register", username: "maicon", password: "senha-boa-123" });
  await esperar(() => recebidas.some((m) => m.type === "auth"), 5000, "auth");
  await esperar(() => recebidas.some((m) => m.type === "authenticated"), 5000, "authenticated");
  enviar({ type: "join-room", code: "PATIO" });
  await esperar(() => recebidas.some((m) => m.type === "room-joined"), 5000, "room-joined");
  return { ws, enviar, recebidas };
}

const SVG = '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>';
const BOTOES = [
  { action: "tocar", Icone: SVG, actionText: "Tocar", styles: "background:#1f2937;color:#c7f277" },
  {
    texto: "exemplo de texto interativo [abrir] e mais [fechar]",
    actions: {
      abrir: { action: "pedir", Icone: SVG, actionText: "Pedir" },
      fechar: { action: "encerrar", actionText: "Encerrar" },
    },
  },
];

const resposta = await fetch(`http://127.0.0.1:${servidor.painel.porta}/api/bots`, {
  method: "POST",
  headers: { Authorization: basic, "Content-Type": "application/json", "X-Vertice-Admin": "1" },
  body: JSON.stringify({
    nome: "Bot dos Botões",
    canaisTexto: [{ code: "PATIO" }],
    canaisVoz: ["PATIO"],
    intents: ["MESSAGES"],
  }),
});
assert.equal(resposta.status, 201, await resposta.clone().text());
const criado = await resposta.json();

const cliques = [];
const bot = new Bot({ token: criado.token, baseUrl, botoes: BOTOES });
bot.on("interaction.created", (dados) => cliques.push(dados));

const transporte = await criarTransporteWrtc();
const voz = new Voz(bot, { transporte });
const pessoa = await entrarComoPessoa();

try {
  await bot.start();
  await voz.entrar("PATIO");

  const card = await esperar(
    () =>
      pessoa.recebidas
        .filter((m) => m.type === "peer-joined")
        .find((m) => m.peer?.id === `bot:${criado.bot.id}`),
    15_000,
    "o card do bot na sala",
  );
  const noCard = card.peer.botoes;
  const texto = noCard.find((botao) => botao.texto);
  checar(
    "a pessoa vê os botões no card do bot",
    noCard[0].action === "tocar" &&
      texto?.texto === "exemplo de texto interativo [abrir] e mais [fechar]" &&
      JSON.stringify(Object.keys(texto.actions)) === '["abrir","fechar"]',
    JSON.stringify(noCard),
  );

  pessoa.enviar({
    type: "bot:acao",
    bot: criado.bot.id,
    sala: "PATIO",
    action: "tocar",
  });
  const clique = await esperar(() => cliques[0], 10_000, "o interaction.created no bot");
  checar(
    "o clique chega ao bot com a ação e o autor",
    clique.action === "tocar" && clique.autor === "maicon" && clique.sala === "PATIO",
    JSON.stringify(clique),
  );

  const resultado = await esperar(
    () => pessoa.recebidas.find((m) => m.type === "bot:acao:resultado"),
    5_000,
    "o resultado do clique",
  );
  checar("a pessoa recebe ok do servidor", resultado.ok === true);

  // Trocar os botões ao vivo: a sala é avisada sem reconectar.
  const antes = pessoa.recebidas.length;
  bot.botoes([{ action: "pular", Icone: SVG, actionText: "Pular" }]);
  const atualizado = await esperar(
    () =>
      pessoa.recebidas
        .slice(antes)
        .find((m) => m.type === "peer-updated" && m.peer?.id === `bot:${criado.bot.id}`),
    10_000,
    "o peer-updated com os botões novos",
  );
  checar(
    "trocar os botões pelo SDK avisa a sala",
    atualizado.peer.botoes.length === 1 && atualizado.peer.botoes[0].action === "pular",
    JSON.stringify(atualizado.peer.botoes),
  );

  // Ação que não existe mais: o servidor recusa.
  const antesDoErro = pessoa.recebidas.length;
  pessoa.enviar({ type: "bot:acao", bot: criado.bot.id, sala: "PATIO", action: "tocar" });
  const recusa = await esperar(
    () =>
      pessoa.recebidas
        .slice(antesDoErro)
        .find((m) => m.type === "bot:acao:resultado"),
    5_000,
    "a recusa",
  );
  checar("ação fora da lista é recusada", recusa.ok === false, recusa.erro);
} finally {
  voz.sair();
  pessoa.ws.close();
  transporte.fechar();
  await bot.stop();
  await servidor.close();
  rmSync(pasta, { recursive: true, force: true });
}

const passou = verificacoes.filter(Boolean).length;
console.log(`\nBotões: ${passou}/${verificacoes.length} verificações passaram`);
process.exit(passou === verificacoes.length ? 0 : 1);
