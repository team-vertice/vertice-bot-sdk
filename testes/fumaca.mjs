// Smoke test of the SDK against the real server: two bots in the same channel,
// one answers the other's command. No client, no browser — just the package as
// it is published (`dist/`).
//
//   node testes/fumaca.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Bot, wavDeTom } from "../dist/src/index.js";

// Sibling checkout of the Vértice server (override with VERTICE_SERVIDOR).
const raiz =
  process.env.VERTICE_SERVIDOR ??
  new URL("../../discord2/", import.meta.url).pathname;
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
/**
 * Calls the admin panel API with the test admin credentials.
 *
 * @param {string} caminho Path on the panel server (e.g. `/api/bots`).
 * @param {RequestInit} [opcoes] Extra `fetch` options.
 * @returns {Promise<Response>} The panel response.
 */
const painel = (caminho, opcoes = {}) =>
  fetch(`http://127.0.0.1:${servidor.painel.porta}${caminho}`, {
    ...opcoes,
    headers: { Authorization: basic, ...(opcoes.headers ?? {}) },
  });

/**
 * Creates a bot through the admin panel and returns the creation payload.
 *
 * @param {string} nome Bot name; the server derives the login from it.
 * @returns {Promise<{ token: string, bot: { id: string, usuario: string } }>}
 */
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

/**
 * Waits for an event that satisfies the predicate inside the list that has
 * already arrived.
 *
 * @param {unknown[]} lista Events collected so far.
 * @param {(item: any) => unknown} teste Predicate applied to every item.
 * @param {number} [ms] Timeout in milliseconds.
 * @returns {Promise<any>} The first matching event.
 * @throws {Error} When no event matches before the timeout.
 */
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

  // B sends the command; A receives it as a bot message and replies.
  const comando = await b.enviar("PATIO", "!ping");
  assert.equal(comando.texto, "!ping");
  assert.equal(comando.autorBot, true);

  const vistoPorA = await esperar(recebidasA, (m) => m.texto === "!ping");
  assert.equal(vistoPorA.autorId, criadoB.bot.id, "A reconhece o autor bot");
  assert.equal(vistoPorA.sala, "PATIO");

  // The reply exists and belongs to bot A — but it does not come back as an
  // event: the channel has a `!` prefix, so only messages that start with it
  // are delivered to the bot.
  await esperar([() => ultimaResposta], (fn) => fn() !== null);
  assert.equal(ultimaResposta.texto, "pong");
  assert.equal(ultimaResposta.sala, "PATIO");
  assert.equal(ultimaResposta.autorBot, true);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(recebidasB.filter((m) => m.texto === "pong").length, 0);
  assert.equal(recebidasA.filter((m) => m.texto === "pong").length, 0);

  // A does not run its own commands: exactly one "pong" in the history.
  const historico = await a.historico("PATIO");
  assert.equal(historico.mensagens.filter((m) => m.texto === "pong").length, 1);

  // Deleting the command (B's) reaches A as `message.deleted`.
  await b.apagar("PATIO", comando.id);
  const apagada = await esperar(apagadasA, (d) => d.id === comando.id);
  assert.equal(apagada.sala, "PATIO");

  // What the bot announces goes in `identify`: the client uses it for autocomplete.
  const pronto = prontidoesA[0];
  assert.ok(pronto, "o ready precisa ter chegado");
  assert.deepEqual(pronto.comandos, [
    { nome: "ping", descricao: "responde pong" },
  ]);

  // ---- mention: in a channel with a prefix, `@eco` arrives even without the `!`
  await b.enviar("PATIO", "@eco chega aí");
  const chamado = await esperar(mencoesA, (m) => m.texto === "@eco chega aí");
  assert.equal(chamado.autorId, criadoB.bot.id);
  assert.equal(chamado.sala, "PATIO");
  assert.equal(
    recebidasA.filter((m) => m.texto === "@eco chega aí").length,
    0,
    "canal com prefixo não entrega a mensagem comum, só a menção",
  );

  // ---- voice message: audio generated, sent and downloaded back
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
