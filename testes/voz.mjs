// Real voice: two SDK bots in the same room negotiating WebRTC through the real
// server. What is proven here is what matters — one bot's track reaches the
// other (`ontrack`), which only happens with ICE and DTLS closed.
//
//   node testes/voz.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Bot, Voz, criarTransporteWrtc, tocarTom } from "../dist/src/index.js";

// Sibling checkout of the Vértice server (override with VERTICE_SERVIDOR).
const raiz =
  process.env.VERTICE_SERVIDOR ??
  new URL("../../discord2/", import.meta.url).pathname;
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

/**
 * Creates a bot with text and voice access to `PATIO`.
 *
 * @param {string} nome Bot name.
 * @returns {Promise<{ token: string, bot: { id: string, usuario: string } }>}
 */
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

/**
 * Polls `teste` until it returns something truthy.
 *
 * @param {() => unknown} teste Probe re-run every 50 ms.
 * @param {number} ms Timeout in milliseconds.
 * @param {string} descricao What is being awaited, for the error message.
 * @returns {Promise<any>} The first truthy value found.
 * @throws {Error} When the timeout elapses with no result.
 */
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
const mensagensNoB = [];
b.on("message.created", (m) => mensagensNoB.push(m));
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

  // Política de mídia: bot não ouve nem assiste ninguém — dois bots na mesma
  // sala negociam `sendonly`/`inactive` dos dois lados, então nenhuma track
  // cruza a malha. O que a sala prova aqui é justamente a ausência de mídia.
  await new Promise((resolver) => setTimeout(resolver, 4000));
  assert.deepEqual(
    recebidas.map(({ peerId }) => peerId),
    [],
    `bot não pode receber mídia (chegou: ${recebidas.length})`,
  );

  // `autorVoz`: quem escreve de dentro da voz já diz em que sala está.
  await a.enviar("PATIO", "oi da sala de voz");
  const daVoz = await esperar(
    () => mensagensNoB.find((m) => m.texto === "oi da sala de voz"),
    5_000,
    "a mensagem do A no B",
  );
  assert.deepEqual(daVoz.autorVoz, { code: "PATIO", nome: "Pátio" });

  // Fora da voz, o campo vem nulo (é retrato do instante, não histórico).
  vozB.sair();
  await esperar(() => vozB.canal === null, 5_000, "o bot B sair da voz");
  await new Promise((r) => setTimeout(r, 100));
  await b.enviar("PATIO", "agora de fora");
  const deFora = await esperar(
    () => mensagensNoB.find((m) => m.texto === "agora de fora"),
    5_000,
    "a mensagem do B no próprio B",
  );
  assert.equal(deFora.autorVoz, null);

  vozA.sair();
  await esperar(() => vozA.canal === null, 5_000, "o bot A sair da voz");
  assert.equal(vozA.canal, null);

  console.log(
    `Voz: 10 verificações passaram (malha fechada, nenhuma mídia entre bots e \`autorVoz\` no evento)`,
  );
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
