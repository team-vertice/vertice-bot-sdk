// Fumaça do SDK contra o servidor de verdade: dois bots no mesmo canal, um
// responde ao comando do outro. Sem cliente, sem navegador — só o pacote como
// ele é publicado (`dist/`).
//
//   node testes/fumaca.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Bot, wavDeTom } from "../dist/src/index.js";

const raiz = new URL("../../", import.meta.url).pathname;
const pasta = mkdtempSync(join(tmpdir(), "sdk-bots-"));
process.env.VERTICE_CHAT_DADOS = pasta;
process.env.VERTICE_AUTH = "servidor";
process.env.VERTICE_JWT_SEGREDO = "segredo-de-teste-com-mais-de-32-caracteres";
process.env.VERTICE_ADMIN_PORT = "0";
process.env.VERTICE_ADMIN_SENHA = "senha-do-painel-123";
delete process.env.DATABASE_URL;
delete process.env.VERTICE_CHAT_S3_ENDPOINT;

const { startVerticeServer } = await import(join(raiz, "server/server.js"));
const servidor = await startVerticeServer({ port: 0, chat: { dados: pasta } });
const basic = `Basic ${Buffer.from("admin:senha-do-painel-123").toString("base64")}`;
const painel = (caminho, opcoes = {}) =>
  fetch(`http://127.0.0.1:${servidor.painel.porta}${caminho}`, {
    ...opcoes,
    headers: { Authorization: basic, ...(opcoes.headers ?? {}) },
  });

async function criarBot(nome) {
  const resposta = await painel("/api/bots", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Vertice-Admin": "1" },
    body: JSON.stringify({
      nome,
      canaisTexto: [{ code: "PATIO", prefixo: "!" }],
      intents: ["MESSAGES"],
    }),
  });
  assert.equal(resposta.status, 201, await resposta.clone().text());
  return resposta.json();
}

/** Espera um evento que satisfaça o teste, dentro da lista que já chegou. */
async function esperar(lista, teste, ms = 5000) {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    const achado = lista.find(teste);
    if (achado) return achado;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("não chegou o evento esperado");
}

const criadoA = await criarBot("Eco");
const criadoB = await criarBot("Rádio");
const recebidasA = [];
const recebidasB = [];
const apagadasA = [];
const mencoesA = [];
const prontidoesA = [];

const a = new Bot({ token: criadoA.token, baseUrl: `http://127.0.0.1:${servidor.port}`, log: (l) => console.log("[A]", l) });
const b = new Bot({ token: criadoB.token, baseUrl: `http://127.0.0.1:${servidor.port}`, log: (l) => console.log("[B]", l) });
a.on("message.created", (m) => recebidasA.push(m));
b.on("message.created", (m) => recebidasB.push(m));
a.on("message.deleted", (d) => apagadasA.push(d));
a.on("mention", (m) => mencoesA.push(m));
a.on("ready", (d) => prontidoesA.push(d));
let ultimaResposta = null;
a.command("ping", { descricao: "responde pong" }, async ({ responder }) => {
  ultimaResposta = await responder("pong");
});

try {
  await a.start();
  await b.start();
  assert.equal(a.bot?.usuario, "eco");
  assert.equal(a.estado, "pronto");
  assert.deepEqual(a.canais?.texto.map((c) => c.code), ["PATIO"]);

  // B manda o comando; A recebe como mensagem de bot e responde.
  const comando = await b.enviar("PATIO", "!ping");
  assert.equal(comando.texto, "!ping");
  assert.equal(comando.autorBot, true);

  const vistoPorA = await esperar(recebidasA, (m) => m.texto === "!ping");
  assert.equal(vistoPorA.autorId, criadoB.bot.id, "A reconhece o autor bot");
  assert.equal(vistoPorA.sala, "PATIO");

  // A resposta existe e é do bot A — mas não volta como evento: o canal tem
  // prefixo `!`, então só o que começa com ele é entregue ao bot.
  await esperar([() => ultimaResposta], (fn) => fn() !== null);
  assert.equal(ultimaResposta.texto, "pong");
  assert.equal(ultimaResposta.sala, "PATIO");
  assert.equal(ultimaResposta.autorBot, true);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(recebidasB.filter((m) => m.texto === "pong").length, 0);
  assert.equal(recebidasA.filter((m) => m.texto === "pong").length, 0);

  // A não executa os próprios comandos: um só "pong" no histórico.
  const historico = await a.historico("PATIO");
  assert.equal(historico.mensagens.filter((m) => m.texto === "pong").length, 1);

  // Apagar o comando (do B) chega ao A como `message.deleted`.
  await b.apagar("PATIO", comando.id);
  const apagada = await esperar(apagadasA, (d) => d.id === comando.id);
  assert.equal(apagada.sala, "PATIO");

  // O que o bot anuncia vai no `identify`: o cliente usa para o autocompletar.
  const pronto = prontidoesA[0];
  assert.ok(pronto, "o ready precisa ter chegado");
  assert.deepEqual(pronto.comandos, [
    { nome: "ping", descricao: "responde pong" },
  ]);

  // ---- menção: em canal com prefixo, `@eco` chega mesmo sem o `!`
  await b.enviar("PATIO", "@eco chega aí");
  const chamado = await esperar(mencoesA, (m) => m.texto === "@eco chega aí");
  assert.equal(chamado.autorId, criadoB.bot.id);
  assert.equal(chamado.sala, "PATIO");
  assert.equal(
    recebidasA.filter((m) => m.texto === "@eco chega aí").length,
    0,
    "canal com prefixo não entrega a mensagem comum, só a menção",
  );

  // ---- mensagem de voz: áudio gerado, enviado e baixado de volta
  const wav = wavDeTom({ segundos: 0.3, frequencia: 440 });
  const recado = await a.enviarVoz("PATIO", wav, { nome: "recado.wav" });
  assert.equal(recado.tipo, "voz");
  assert.equal(recado.arquivo.mime, "audio/wav");
  assert.equal(recado.arquivo.tamanho, wav.length);

  const noHistorico = (await b.historico("PATIO")).mensagens.find((m) => m.id === recado.id);
  assert.equal(noHistorico.tipo, "voz", "a mensagem de voz fica no histórico");

  const baixado = await fetch(new URL(recado.arquivo.url, `http://127.0.0.1:${servidor.port}`));
  assert.equal(baixado.status, 200);
  const bytes = new Uint8Array(await baixado.arrayBuffer());
  assert.deepEqual(bytes, wav, "o áudio volta igual ao que foi enviado");

  console.log("SDK: 25 verificações passaram");
} finally {
  await a.stop();
  await b.stop();
  await servidor.close();
  rmSync(pasta, { recursive: true, force: true });
}
process.exit(0);
