// Vídeo de verdade: dois bots na mesma sala, o A publica uma track de vídeo com
// quadros I420 e o B recebe a imagem — com a malha fechada (ICE + DTLS).
//
//   node testes/video.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Bot, Voz, criarTransporteWrtc } from "../dist/src/index.js";

// O sink só serve para contar quadros: é a prova de que imagem chegou (ou parou).
const moduloWrtc = await import("@roamhq/wrtc");
const wrtc = moduloWrtc.default ?? moduloWrtc;

const raiz =
  process.env.VERTICE_SERVIDOR ??
  new URL("../../discord2/", import.meta.url).pathname;
const pasta = mkdtempSync(join(tmpdir(), "sdk-video-"));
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

const criadoA = await criarBot("Cinema A");
const criadoB = await criarBot("Cinema B");
const a = new Bot({ token: criadoA.token, baseUrl });
const b = new Bot({ token: criadoB.token, baseUrl });

const erros = [];
for (const [rotulo, bot] of [
  ["A", a],
  ["B", b],
]) bot.on("error", ({ codigo, mensagem }) => erros.push({ rotulo, codigo, mensagem }));

const transporteA = await criarTransporteWrtc();
const transporteB = await criarTransporteWrtc();
const recebidas = [];
const vozA = new Voz(a, { transporte: transporteA });
let quadros = 0;
const sinks = [];
const vozB = new Voz(b, {
  transporte: transporteB,
  aoReceberTrack: (peerId, track) => {
    recebidas.push({ peerId, track });
    if (track.kind !== "video") return;
    // Um sink por track de vídeo: a renegociação pode trazer uma nova.
    const sink = new wrtc.nonstandard.RTCVideoSink(track);
    sink.onframe = () => {
      quadros += 1;
    };
    sinks.push(sink);
  },
});

// Quadro I420: Y (largura × altura) + U e V (um quarto cada) = 1,5 byte/pixel.
const largura = 160;
const altura = 120;
const quadro = new Uint8ClampedArray(largura * altura * 1.5);
const fonteVideo = transporteA.criarFonteDeVideo();
const trackVideo = fonteVideo.createTrack();
let pintando = null;
const comecarQuadros = () => {
  let tom = 16;
  pintando = setInterval(() => {
    quadro.fill(tom);
    tom = tom === 16 ? 235 : 16;
    fonteVideo.onFrame({ width: largura, height: altura, data: quadro });
  }, 100);
};
const pararQuadros = () => {
  if (pintando) clearInterval(pintando);
  pintando = null;
};

try {
  await a.start();
  await b.start();
  await vozA.entrar("PATIO");
  await vozB.entrar("PATIO");

  // A m-line de vídeo existe desde a primeira oferta; o que falta é a track.
  const video = await esperar(
    () => recebidas.find(({ track }) => track.kind === "video"),
    20_000,
    "a m-line de vídeo no B",
  );
  await new Promise((r) => setTimeout(r, 1500));
  checar("antes de transmitir, nenhum quadro chega", quadros === 0, `${quadros} quadro(s)`);

  // Publicar força a renegociação; os quadros começam a atravessar.
  await vozA.transmitir(trackVideo);
  comecarQuadros();
  checar("transmitindo", vozA.video === trackVideo);
  const comImagem = await esperar(() => quadros >= 3, 20_000, "os quadros chegarem no B");
  checar("o B recebeu imagem de verdade", Boolean(comImagem), `${quadros} quadros`);

  // Parar: os quadros param de chegar.
  await vozA.transmitir(null);
  pararQuadros();
  checar("parou de transmitir", vozA.video === null);
  const antes = quadros;
  await new Promise((r) => setTimeout(r, 2000));
  checar(
    "depois de parar, os quadros param",
    quadros - antes <= 2,
    `${antes} → ${quadros}`,
  );

  // E volta: prova que a m-line continua utilizável nos dois sentidos.
  await vozA.transmitir(trackVideo);
  comecarQuadros();
  const voltou = await esperar(() => quadros > antes + 2, 20_000, "os quadros voltarem");
  checar("voltar a transmitir funciona", Boolean(voltou), `${quadros} quadros`);

  for (const sink of sinks) sink.stop();
} finally {
  pararQuadros();
  vozA.sair();
  vozB.sair();
  transporteA.fechar();
  transporteB.fechar();
  await a.stop();
  await b.stop();
  await servidor.close();
  rmSync(pasta, { recursive: true, force: true });
}

const passou = verificacoes.filter(Boolean).length;
console.log(`\nVídeo: ${passou}/${verificacoes.length} verificações passaram`);
process.exit(passou === verificacoes.length ? 0 : 1);
