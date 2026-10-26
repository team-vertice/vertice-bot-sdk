// Vídeo do bot para uma pessoa: o bot publica a track na `video[0]`, um peer
// tipo navegador (o mesmo do `voz-cliente.mjs`) recebe a imagem de verdade, e o
// bot **não** recebe nada de ninguém — é a política de mídia do contrato.
//
//   node testes/video.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Bot, Voz, criarTransporteWrtc } from "../dist/src/index.js";

const moduloWrtc = await import("@roamhq/wrtc");
const wrtc = moduloWrtc.default ?? moduloWrtc;
const { RTCPeerConnection, nonstandard } = wrtc;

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

async function esperar(teste, ms, descricao) {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    const achado = teste();
    if (achado) return achado;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`não chegou: ${descricao}`);
}

const criado = await (
  await fetch(`http://127.0.0.1:${servidor.painel.porta}/api/bots`, {
    method: "POST",
    headers: {
      Authorization: basic,
      "Content-Type": "application/json",
      "X-Vertice-Admin": "1",
    },
    body: JSON.stringify({
      nome: "Cinema",
      canaisTexto: [{ code: "PATIO" }],
      canaisVoz: ["PATIO"],
      intents: ["MESSAGES"],
    }),
  })
).json();
const idDoBot = `bot:${criado.bot.id}`;

// A "pessoa": convidado no WebSocket, como o cliente do navegador faz.
const doHumano = [];
const humano = new WebSocket(baseUrl.replace("http", "ws"));
humano.addEventListener("message", (evento) =>
  doHumano.push(JSON.parse(String(evento.data))),
);
await new Promise((ok, falha) => {
  humano.addEventListener("open", ok, { once: true });
  humano.addEventListener("error", falha, { once: true });
});
humano.send(JSON.stringify({ type: "cliente", protocolo: 1, versao: "teste" }));
await esperar(() => doHumano.some((m) => m.type === "session"), 5000, "session");
humano.send(JSON.stringify({ type: "guest", name: "Espectador" }));
await esperar(() => doHumano.some((m) => m.type === "authenticated"), 5000, "authenticated");
humano.send(JSON.stringify({ type: "join-room", code: "PATIO" }));
await esperar(() => doHumano.some((m) => m.type === "room-joined"), 5000, "room-joined");

const recebidas = [];
const bot = new Bot({ token: criado.token, baseUrl });
const transporte = await criarTransporteWrtc();
const voz = new Voz(bot, {
  transporte,
  aoReceberTrack: (peerId, track) => recebidas.push({ peerId, track }),
});

// O peer do navegador: só recebe, nunca oferece nem manda track.
const pc = new RTCPeerConnection({ iceServers: [] });
const pendentes = [];
let quadros = 0;
const sinks = [];
let sinalizando = true;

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
  if (track.kind !== "video") return;
  const sink = new nonstandard.RTCVideoSink(track);
  sink.onframe = () => {
    quadros += 1;
  };
  sinks.push(sink);
};

/** Responde as ofertas do bot e alimenta os candidatos, como o cliente faz. */
const sinalizar = (async () => {
  while (sinalizando) {
    for (const mensagem of doHumano.splice(0)) {
      if (mensagem.type !== "signal" || mensagem.from !== idDoBot) {
        if (mensagem.type !== "signal") doHumano.push(mensagem);
        continue;
      }
      const sinal = mensagem.signal;
      if (sinal.type === "offer") {
        await pc.setRemoteDescription(sinal.description ?? { type: "offer", sdp: sinal.sdp });
        for (const candidato of pendentes.splice(0))
          await pc.addIceCandidate(candidato).catch(() => undefined);
        const resposta = await pc.createAnswer();
        await pc.setLocalDescription(resposta);
        humano.send(
          JSON.stringify({
            type: "signal",
            to: idDoBot,
            signal: { type: "answer", description: resposta },
          }),
        );
        continue;
      }
      if (sinal.type === "candidate") {
        if (pc.remoteDescription)
          await pc.addIceCandidate(sinal.candidate).catch(() => undefined);
        else pendentes.push(sinal.candidate);
      }
    }
    await new Promise((r) => setTimeout(r, 25));
  }
})();

// Quadro I420: Y (largura × altura) + U e V (um quarto cada) = 1,5 byte/pixel.
const largura = 160;
const altura = 120;
const quadro = new Uint8ClampedArray(largura * altura * 1.5);
const fonteVideo = transporte.criarFonteDeVideo();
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
  await bot.start();
  await voz.entrar("PATIO");
  await esperar(() => pc.connectionState === "connected", 20_000, "a malha fechar");

  await new Promise((r) => setTimeout(r, 1500));
  checar("antes de transmitir, nenhum quadro chega", quadros === 0, `${quadros} quadro(s)`);

  // Publicar força a renegociação; os quadros começam a atravessar.
  await voz.transmitir(trackVideo);
  comecarQuadros();
  const comImagem = await esperar(() => quadros >= 3, 20_000, "os quadros chegarem");
  checar("a pessoa recebe imagem de verdade", Boolean(comImagem), `${quadros} quadros`);

  await voz.transmitir(null);
  pararQuadros();
  const antes = quadros;
  await new Promise((r) => setTimeout(r, 2000));
  checar("depois de parar, os quadros param", quadros - antes <= 2, `${antes} → ${quadros}`);

  await voz.transmitir(trackVideo);
  comecarQuadros();
  const voltou = await esperar(() => quadros > antes + 2, 20_000, "os quadros voltarem");
  checar("voltar a transmitir funciona", Boolean(voltou), `${quadros} quadros`);

  checar(
    "o bot não recebeu mídia de ninguém",
    recebidas.length === 0,
    `${recebidas.length} track(s)`,
  );
} finally {
  sinalizando = false;
  pararQuadros();
  for (const sink of sinks) sink.stop();
  voz.sair();
  pc.close();
  humano.close();
  transporte.fechar();
  await bot.stop();
  await new Promise((r) => setTimeout(r, 100));
  await sinalizar.catch(() => undefined);
  await servidor.close();
  rmSync(pasta, { recursive: true, force: true });
}

const passou = verificacoes.filter(Boolean).length;
console.log(`\nVídeo: ${passou}/${verificacoes.length} verificações passaram`);
process.exit(passou === verificacoes.length ? 0 : 1);
