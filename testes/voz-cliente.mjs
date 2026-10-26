// The bot talking to a **browser** client, not to another bot.
//
// The browser sends SDP in `description` (client/src/types/signaling.ts) and the
// bot contract speaks `sdp` (server/bots/README.md). This script proves both
// sides: first with a fake transport (both formats, both directions) and then
// end to end, with a real "client" on wrtc — the bot's offer arrives in the
// browser format, the browser answers, and the 440 Hz tone comes out on the
// other side (peak > 0, that is: not silence).
//
//   npm run build && node testes/voz-cliente.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import wrtc from "@roamhq/wrtc";
import { Bot, Voz, criarTransporteWrtc, tocarTom } from "../dist/src/index.js";

const { RTCPeerConnection, nonstandard } = wrtc;

// ---- 1. Unit: both SDP names, with a fake transport and a fake bot ----------

/**
 * Builds a minimal {@link Bot} stand-in: it records actions and lets the test
 * emit gateway events by hand.
 *
 * @returns {object} A fake bot with `emitir`, `mudarEstado` and the recorded actions.
 */
function botFalso() {
  const ouvintes = new Map();
  const acoes = [];
  let aoMudarEstado = null;
  return {
    acoes,
    iceServers: [],
    on(nome, fn) {
      if (!ouvintes.has(nome)) ouvintes.set(nome, new Set());
      ouvintes.get(nome).add(fn);
      return this;
    },
    aoMudarEstado(fn) {
      aoMudarEstado = fn;
      return this;
    },
    mudarEstado(estado) {
      aoMudarEstado?.(estado);
    },
    agir(tipo, dados) {
      acoes.push({ tipo, ...dados });
    },
    emitir(nome, dados) {
      for (const fn of ouvintes.get(nome) ?? []) fn(dados);
    },
    sinais: () => acoes.filter((acao) => acao.tipo === "voice.signal"),
  };
}

/**
 * Builds a transport stand-in whose connections record the descriptions they
 * receive, so the test can assert what the mesh applied.
 *
 * @returns {object} A fake transport exposing the connections it created.
 */
function transporteFalso() {
  const conexoes = [];
  return {
    conexoes,
    criarConexao() {
      const conexao = {
        signalingState: "stable",
        localDescription: null,
        remoteDescription: null,
        transceivers: [],
        addTransceiver(tipo, opcoes) {
          this.transceivers.push({
            tipo,
            direction: opcoes?.direction ?? "sendrecv",
            sender: { track: null, replaceTrack: async () => undefined },
          });
        },
        getTransceivers() {
          return this.transceivers;
        },
        createOffer: async () => ({ type: "offer", sdp: "v=0 oferta do bot" }),
        createAnswer: async () => ({ type: "answer", sdp: "v=0 resposta do bot" }),
        async setLocalDescription(descricao) {
          this.localDescription = descricao;
          this.signalingState =
            descricao.type === "offer" ? "have-local-offer" : "stable";
        },
        async setRemoteDescription(descricao) {
          this.remoteDescription = descricao;
        },
        async addIceCandidate() {},
        close() {
          this.closed = true;
        },
        onicecandidate: null,
        ontrack: null,
      };
      conexoes.push(conexao);
      return conexao;
    },
    criarFonteDeAudio: () => ({ createTrack: () => ({ id: "track" }) }),
    fechar() {},
  };
}

/**
 * Wires a {@link Voz} to the fake bot and the fake transport, capturing logs.
 *
 * @returns {{ bot: object, transporte: object, logs: string[], voz: import("../dist/src/index.js").Voz }}
 */
function vozDeMentira() {
  const bot = botFalso();
  const transporte = transporteFalso();
  const logs = [];
  const voz = new Voz(bot, {
    transporte,
    track: { id: "track" },
    log: (linha) => logs.push(linha),
  });
  return { bot, transporte, logs, voz };
}

/**
 * Waits for a signal the fake bot has already sent that matches `teste`.
 *
 * @param {object} bot Fake bot to inspect.
 * @param {(sinal: any) => unknown} teste Predicate applied to every signal.
 * @param {number} [ms] Timeout in milliseconds.
 * @returns {Promise<any>} The first matching signal.
 * @throws {Error} When the bot sends no matching signal in time.
 */
const esperarSinal = async (bot, teste, ms = 1000) => {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    const achado = bot.sinais().find(teste);
    if (achado) return achado;
    await new Promise((resolver) => setTimeout(resolver, 5));
  }
  throw new Error("o bot não mandou sinal nenhum");
};


{
  // The bot offers: `sdp` for the bot contract, `description` for the browser.
  const { bot, transporte, logs } = vozDeMentira();
  bot.emitir("voice.joined", { code: "PATIO", nome: "Pátio", eu: "bot:1", peers: [] });
  bot.emitir("voice.peer.joined", { id: "pessoa-1", nome: "Ana" });
  const oferta = await esperarSinal(bot, (sinal) => sinal.signal.type === "offer");
  assert.equal(oferta.para, "pessoa-1");
  assert.equal(oferta.signal.sdp, "v=0 oferta do bot", "o contrato do bot continua em `sdp`");
  assert.equal(
    oferta.signal.description?.sdp,
    "v=0 oferta do bot",
    "o cliente do navegador lê `description`",
  );
  assert.equal(oferta.signal.description?.type, "offer");
  assert.equal(transporte.conexoes.length, 1);
  assert.deepEqual(logs.filter((linha) => linha.includes("falhou")), []);
  // Política de mídia: o bot fala e não ouve. `inactive` nas outras duas m-lines
  // é o que impede o navegador de mandar som da tela/tela para ele.
  assert.deepEqual(
    transporte.conexoes[0].transceivers.map((item) => item.direction),
    ["sendonly", "inactive", "inactive"],
    "o bot publica no microfone e não recebe em nenhuma m-line",
  );
}

{
  // The client offers in the browser format: the bot has to answer.
  const { bot, transporte, logs } = vozDeMentira();
  bot.emitir("voice.signal", {
    de: "pessoa-2",
    signal: {
      type: "offer",
      description: { type: "offer", sdp: "v=0 oferta do navegador" },
    },
  });
  const resposta = await esperarSinal(
    bot,
    (sinal) => sinal.signal.type === "answer",
  );
  assert.equal(resposta.para, "pessoa-2");
  assert.equal(resposta.signal.sdp, "v=0 resposta do bot");
  assert.equal(resposta.signal.description?.sdp, "v=0 resposta do bot");
  assert.equal(
    transporte.conexoes[0].remoteDescription?.sdp,
    "v=0 oferta do navegador",
    "a oferta do navegador precisa chegar no setRemoteDescription",
  );
  assert.deepEqual(logs.filter((linha) => linha.includes("falhou")), []);
}

{
  // The browser's answer also arrives in `description`.
  const { bot, transporte, logs } = vozDeMentira();
  bot.emitir("voice.joined", { code: "PATIO", nome: "Pátio", eu: "bot:1", peers: [] });
  bot.emitir("voice.peer.joined", { id: "pessoa-3", nome: "Bia" });
  bot.emitir("voice.signal", {
    de: "pessoa-3",
    signal: {
      type: "answer",
      description: { type: "answer", sdp: "v=0 resposta do navegador" },
    },
  });
  const fim = Date.now() + 500;
  let conexao;
  while (!conexao && Date.now() < fim) {
    conexao = transporte.conexoes.find((item) => item.remoteDescription);
    if (!conexao) await new Promise((resolver) => setTimeout(resolver, 5));
  }
  assert.equal(
    conexao?.remoteDescription?.sdp,
    "v=0 resposta do navegador",
    "a resposta do navegador precisa chegar no setRemoteDescription",
  );
  assert.deepEqual(logs.filter((linha) => linha.includes("falhou")), []);
}

console.log(
  "Formato do sinal: 3 verificações passaram (sdp + description, nas duas direções)",
);

{
  // The gateway dropped: the seat in the room is gone (the server releases it
  // when the socket closes). `voz.canal` must go back to null, otherwise
  // `entrar` answers "already in …" forever.
  const { bot, transporte, voz } = vozDeMentira();
  bot.emitir("voice.joined", { code: "PATIO", nome: "Pátio", eu: "bot:1", peers: [] });
  bot.emitir("voice.peer.joined", { id: "pessoa-4", nome: "Caio" });
  assert.equal(voz.canal, "PATIO");
  assert.equal(transporte.conexoes.length, 1);
  bot.mudarEstado("reconectando");
  assert.equal(voz.canal, null, "o bot precisa soltar a sala quando o gateway cai");
  assert.equal(transporte.conexoes[0].closed, true, "as conexões velhas precisam fechar");

  // And joining again works.
  const entrada = voz.entrar("PATIO");
  bot.emitir("voice.joined", { code: "PATIO", nome: "Pátio", eu: "bot:2", peers: [] });
  assert.equal((await entrada).code, "PATIO");
  assert.equal(voz.canal, "PATIO");
}

console.log("Reconexão: a vaga na voz é soltada e o `entrar` volta a valer");

{
  // Two quick `entrar()` calls: the first is superseded and the second waits for
  // `voice.joined`. Neither may hang (the old timer used to drop the new one).
  const { bot, voz } = vozDeMentira();
  const primeira = voz.entrar("PATIO").then(() => "ok", (erro) => erro.message);
  const segunda = voz.entrar("PATIO").then(() => "ok", (erro) => erro.message);
  assert.equal(await primeira, "Outra entrada na voz foi pedida antes desta.");
  bot.emitir("voice.joined", { code: "PATIO", nome: "Pátio", eu: "bot:1", peers: [] });
  assert.equal(await segunda, "ok");
}

console.log("Entradas simultâneas: a antiga é recusada e a nova conclui");

// ---- 2. End to end: bot ↔ "browser" with real audio -------------------------

// Sibling checkout of the Vértice server (override with VERTICE_SERVIDOR).
const raiz =
  process.env.VERTICE_SERVIDOR ??
  new URL("../../discord2/", import.meta.url).pathname;
const pasta = mkdtempSync(join(tmpdir(), "sdk-voz-cliente-"));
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

const criado = await (
  await fetch(`http://127.0.0.1:${servidor.painel.porta}/api/bots`, {
    method: "POST",
    headers: {
      Authorization: basic,
      "Content-Type": "application/json",
      "X-Vertice-Admin": "1",
    },
    body: JSON.stringify({
      nome: "Locutor",
      canaisTexto: [{ code: "PATIO" }],
      canaisVoz: ["PATIO"],
      intents: ["MESSAGES"],
    }),
  })
).json();

const doHumano = [];
/**
 * Waits for a message from the server that matches `teste`, newest first.
 *
 * @param {(mensagem: any) => unknown} teste Predicate applied to each message.
 * @param {number} [ms] Timeout in milliseconds.
 * @returns {Promise<any>} The most recent matching message.
 * @throws {Error} When nothing matches before the timeout.
 */
const esperarDoHumano = async (teste, ms = 8000) => {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    const achada = [...doHumano].reverse().find(teste);
    if (achada) return achada;
    await new Promise((resolver) => setTimeout(resolver, 20));
  }
  throw new Error("não chegou o evento esperado do servidor");
};

// The "browser": joins as a guest, exactly like the real client.
const humano = new WebSocket(baseUrl.replace("http", "ws"));
humano.addEventListener("message", (evento) =>
  doHumano.push(JSON.parse(String(evento.data))),
);
await new Promise((ok, falha) => {
  humano.addEventListener("open", ok, { once: true });
  humano.addEventListener("error", falha, { once: true });
});
humano.send(JSON.stringify({ type: "cliente", protocolo: 1, versao: "teste" }));
await esperarDoHumano((m) => m.type === "session");
humano.send(JSON.stringify({ type: "guest", name: "Ouvinte" }));
await esperarDoHumano((m) => m.type === "authenticated");
humano.send(JSON.stringify({ type: "join-room", code: "PATIO" }));
await esperarDoHumano((m) => m.type === "room-joined");

const bot = new Bot({ token: criado.token, baseUrl });
const transporte = await criarTransporteWrtc();
const fonte = transporte.criarFonteDeAudio();
const voz = new Voz(bot, { transporte, track: fonte.createTrack() });
const idDoBot = `bot:${criado.bot.id}`;

const pc = new RTCPeerConnection({ iceServers: [] });
const candidatosPendentes = [];
let pico = 0;
let recebeuTrack = false;
pc.onicecandidate = ({ candidate }) => {
  if (candidate)
    humano.send(
      JSON.stringify({
        type: "signal",
        to: idDoBot,
        signal: { type: "candidate", candidate: candidate.toJSON() },
      }),
    );
};
pc.ontrack = ({ track }) => {
  if (track.kind !== "audio") return;
  recebeuTrack = true;
  const sink = new nonstandard.RTCAudioSink(track);
  sink.ondata = ({ samples }) => {
    for (const amostra of samples) pico = Math.max(pico, Math.abs(amostra));
  };
};

const pararTom = tocarTom({ fonte, frequencia: 440, amplitude: 0.1 });

try {
  await bot.start();
  const entrada = await voz.entrar("PATIO");
  assert.equal(entrada.code, "PATIO");
  assert.equal(
    entrada.peers.length,
    1,
    "o convidado é o par que já estava na sala",
  );

  // The bot's offer must arrive under both names — that is what the browser reads.
  const sinal = await esperarDoHumano(
    (m) => m.type === "signal" && m.signal?.type === "offer",
  );
  assert.equal(sinal.from, idDoBot);
  assert.ok(sinal.signal.sdp, "o contrato do bot continua em `sdp`");
  assert.ok(sinal.signal.description?.sdp, "o navegador lê `description.sdp`");

  // The client applies it the same way `pares.ts` does: `sinal.description`.
  await pc.setRemoteDescription(sinal.signal.description);
  for (const candidato of candidatosPendentes.splice(0))
    await pc.addIceCandidate(candidato).catch(() => undefined);
  const resposta = await pc.createAnswer();
  await pc.setLocalDescription(resposta);
  // And it answers in the browser format: `{ type: "answer", description }`.
  humano.send(
    JSON.stringify({
      type: "signal",
      to: idDoBot,
      signal: { type: "answer", description: resposta },
    }),
  );

  // The bot's candidates arrive in `candidate`, the same on both sides.
  const prazo = Date.now() + 15_000;
  while (Date.now() < prazo) {
    for (const mensagem of doHumano.splice(0)) {
      if (mensagem.type !== "signal" || mensagem.from !== idDoBot) {
        doHumano.push(mensagem);
        continue;
      }
      if (mensagem.signal?.type !== "candidate") continue;
      if (pc.remoteDescription)
        await pc.addIceCandidate(mensagem.signal.candidate).catch(() => undefined);
      else candidatosPendentes.push(mensagem.signal.candidate);
    }
    if (pc.connectionState === "connected" && pico > 0) break;
    await new Promise((resolver) => setTimeout(resolver, 50));
  }

  assert.equal(
    pc.connectionState,
    "connected",
    "a malha bot ↔ navegador precisa fechar",
  );
  assert.ok(recebeuTrack, "o navegador precisa receber a track do bot");
  assert.ok(pico > 0, `o áudio do bot precisa sair do outro lado (pico ${pico})`);
  console.log(
    `Navegador ↔ bot: ICE/DTLS fechados e áudio chegando (pico ${pico})`,
  );
} finally {
  pararTom();
  voz.sair();
  void bot.stop();
  pc.close();
  humano.close();
  transporte.fechar();
  await new Promise((resolver) => setTimeout(resolver, 100));
  await servidor.close();
  rmSync(pasta, { recursive: true, force: true });
}

console.log("Voz do bot com o cliente do navegador: tudo passou");
process.exit(0);

