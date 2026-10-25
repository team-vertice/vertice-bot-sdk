// Voz de verdade: dois bots do SDK na mesma sala negociando WebRTC pelo
// servidor real. O que se prova aqui é o que importa — a track de um chega no
// outro (`ontrack`), o que só acontece com ICE e DTLS fechados.
//
//   node testes/voz.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Bot, Voz, criarTransporteWrtc, tocarTom } from "../dist/src/index.js";

const raiz = new URL("../../", import.meta.url).pathname;
const pasta = mkdtempSync(join(tmpdir(), "sdk-voz-"));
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

async function criarBot(nome) {
  const resposta = await fetch(`http://127.0.0.1:${servidor.painel.porta}/api/bots`, {
    method: "POST",
    headers: {
      Authorization: basic,
      "Content-Type": "application/json",
      "X-Vertice-Admin": "1",
    },
    body: JSON.stringify({
      nome,
      canaisTexto: [{ code: "PATIO" }],
      canaisVoz: ["PATIO"],
      intents: ["MESSAGES"],
    }),
  });
  assert.equal(resposta.status, 201, await resposta.clone().text());
  return resposta.json();
}

async function esperar(teste, ms, descricao) {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    const achado = teste();
    if (achado) return achado;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`não chegou: ${descricao}`);
}

const criadoA = await criarBot("Radio A");
const criadoB = await criarBot("Radio B");
const a = new Bot({ token: criadoA.token, baseUrl });
const b = new Bot({ token: criadoB.token, baseUrl });

const transporteA = await criarTransporteWrtc();
const transporteB = await criarTransporteWrtc();
const recebidas = [];
const vozA = new Voz(a, { transporte: transporteA });
const vozB = new Voz(b, {
  transporte: transporteB,
  aoReceberTrack: (peerId, track) => recebidas.push({ peerId, track }),
});
const fonte = transporteA.criarFonteDeAudio();
const pararTom = tocarTom({ fonte, frequencia: 440, amplitude: 0.1 });

try {
  await a.start();
  await b.start();

  const entradaA = await vozA.entrar("PATIO");
  assert.equal(entradaA.code, "PATIO");
  assert.equal(entradaA.eu, `bot:${criadoA.bot.id}`);
  assert.deepEqual(entradaA.peers, []);
  assert.equal(vozA.canal, "PATIO");

  const entradaB = await vozB.entrar("PATIO");
  assert.deepEqual(
    entradaB.peers.map((p) => p.id),
    [`bot:${criadoA.bot.id}`],
    "quem já estava na sala aparece para quem entra",
  );

  // O `ontrack` do B só dispara quando a malha fechou: ICE + DTLS + áudio.
  const chegou = await esperar(
    () => recebidas[0],
    20_000,
    "a track de áudio do bot A no bot B",
  );
  assert.equal(chegou.peerId, `bot:${criadoA.bot.id}`);
  assert.ok(chegou.track, "a track recebida não pode ser nula");

  vozA.sair();
  await esperar(() => vozA.canal === null, 5_000, "o bot A sair da voz");
  assert.equal(vozA.canal, null);

  console.log("Voz: 8 verificações passaram (ICE e DTLS fechados entre os dois bots)");
} finally {
  pararTom();
  vozA.sair();
  vozB.sair();
  await a.stop();
  await b.stop();
  transporteA.fechar();
  transporteB.fechar();
  await servidor.close();
  rmSync(pasta, { recursive: true, force: true });
}
process.exit(0);
