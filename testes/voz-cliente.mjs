// O bot falando com um cliente do **navegador**, não com outro bot.
//
// O navegador manda o SDP em `description` (client/src/types/signaling.ts) e o
// contrato do bot fala `sdp` (server/bots/README.md). Este roteiro prova os dois
// lados: primeiro com transporte falso (os dois formatos, nas duas direções) e
// depois de ponta a ponta, com um "cliente" de verdade no wrtc — a oferta do bot
// chega no formato do navegador, o navegador responde, e o tom de 440 Hz sai do
// outro lado (pico > 0, ou seja: não é silêncio).
//
//   npm run build && node testes/voz-cliente.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import wrtc from "@roamhq/wrtc";
import { Bot, Voz, criarTransporteWrtc, tocarTom } from "../dist/src/index.js";

const { RTCPeerConnection, nonstandard } = wrtc;

// ---- 1. Unidade: os dois nomes do SDP, com transporte e bot de mentira ------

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
        addTransceiver() {
          this.transceivers.push({
            direction: "sendrecv",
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
  // O bot oferece: `sdp` para o contrato do bot, `description` para o navegador.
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
}

{
  // O cliente oferece no formato do navegador: o bot tem de responder.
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
  // A resposta do navegador também vem em `description`.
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
  // Gateway caiu: a vaga na sala se perdeu (o servidor libera no fechamento do
  // socket). O `voz.canal` precisa voltar a null, senão `entrar` responde
  // "já estou em …" para sempre.
  const { bot, transporte, voz } = vozDeMentira();
  bot.emitir("voice.joined", { code: "PATIO", nome: "Pátio", eu: "bot:1", peers: [] });
  bot.emitir("voice.peer.joined", { id: "pessoa-4", nome: "Caio" });
  assert.equal(voz.canal, "PATIO");
  assert.equal(transporte.conexoes.length, 1);
  bot.mudarEstado("reconectando");
  assert.equal(voz.canal, null, "o bot precisa soltar a sala quando o gateway cai");
  assert.equal(transporte.conexoes[0].closed, true, "as conexões velhas precisam fechar");

  // E entrar de novo volta a funcionar.
  const entrada = voz.entrar("PATIO");
  bot.emitir("voice.joined", { code: "PATIO", nome: "Pátio", eu: "bot:2", peers: [] });
  assert.equal((await entrada).code, "PATIO");
  assert.equal(voz.canal, "PATIO");
}

console.log("Reconexão: a vaga na voz é soltada e o `entrar` volta a valer");

// ---- 2. Ponta a ponta: bot ↔ "navegador" com áudio de verdade --------------

const raiz = new URL("../../", import.meta.url).pathname;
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
const esperarDoHumano = async (teste, ms = 8000) => {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    const achada = [...doHumano].reverse().find(teste);
    if (achada) return achada;
    await new Promise((resolver) => setTimeout(resolver, 20));
  }
  throw new Error("não chegou o evento esperado do servidor");
};

// O "navegador": entra como convidado, igual ao cliente de verdade.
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

  // A oferta do bot tem de chegar com os dois nomes — é o que o navegador lê.
  const sinal = await esperarDoHumano(
    (m) => m.type === "signal" && m.signal?.type === "offer",
  );
  assert.equal(sinal.from, idDoBot);
  assert.ok(sinal.signal.sdp, "o contrato do bot continua em `sdp`");
  assert.ok(sinal.signal.description?.sdp, "o navegador lê `description.sdp`");

  // O cliente aplica do mesmo jeito que `pares.ts`: `sinal.description`.
  await pc.setRemoteDescription(sinal.signal.description);
  for (const candidato of candidatosPendentes.splice(0))
    await pc.addIceCandidate(candidato).catch(() => undefined);
  const resposta = await pc.createAnswer();
  await pc.setLocalDescription(resposta);
  // E responde no formato do navegador: `{ type: "answer", description }`.
  humano.send(
    JSON.stringify({
      type: "signal",
      to: idDoBot,
      signal: { type: "answer", description: resposta },
    }),
  );

  // Candidatos do bot chegam em `candidate`, igual dos dois lados.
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

