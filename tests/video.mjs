// Video from the bot to a person: the bot publishes the track on `video[0]`, a
// browser-like peer (the same one as `voice-cliente.mjs`) receives the actual
// picture, and the bot receives **nothing** from anyone — that is the contract's
// media policy.
//
//   node tests/video.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Bot, Voice, createWeriftTransport } from "../dist/src/index.js";

const wrtcModule = await import("@roamhq/wrtc");
const wrtc = wrtcModule.default ?? wrtcModule;
const { RTCPeerConnection, nonstandard } = wrtc;

const root =
  process.env.VERTICE_SERVIDOR ??
  new URL("../../discord2/", import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), "sdk-video-"));
process.env.VERTICE_CHAT_DADOS = dir;
process.env.VERTICE_AUTH = "servidor";
process.env.VERTICE_JWT_SEGREDO = "segredo-de-teste-com-mais-de-32-caracteres";
process.env.VERTICE_ADMIN_PORT = "0";
process.env.VERTICE_ADMIN_SENHA = "senha-do-painel-123";
delete process.env.DATABASE_URL;
delete process.env.VERTICE_CHAT_S3_ENDPOINT;

const { startVerticeServer } = await import(join(root, "server/server.js"));
const server = await startVerticeServer({ port: 0, chat: { dados: dir } });
const baseUrl = `http://127.0.0.1:${server.port}`;
const basic = `Basic ${Buffer.from("admin:senha-do-painel-123").toString("base64")}`;

const checks = [];
const check = (name, ok, detail = "") => {
  checks.push(ok);
  console.log(`${ok ? "✔" : "✖"} ${name}${detail ? ` — ${detail}` : ""}`);
};

async function waitFor(probe, ms, description) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const found = probe();
    if (found) return found;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`did not arrive: ${description}`);
}

const created = await (
  await fetch(`http://127.0.0.1:${server.painel.porta}/api/bots`, {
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
const botId = `bot:${created.bot.id}`;

// The "person": a guest on the WebSocket, the way the browser client does it.
const fromHuman = [];
const human = new WebSocket(baseUrl.replace("http", "ws"));
human.addEventListener("message", (event) =>
  fromHuman.push(JSON.parse(String(event.data))),
);
await new Promise((ok, fail) => {
  human.addEventListener("open", ok, { once: true });
  human.addEventListener("error", fail, { once: true });
});
human.send(JSON.stringify({ type: "cliente", protocolo: 1, versao: "teste" }));
await waitFor(() => fromHuman.some((m) => m.type === "session"), 5000, "session");
human.send(JSON.stringify({ type: "guest", name: "Espectador" }));
await waitFor(() => fromHuman.some((m) => m.type === "authenticated"), 5000, "authenticated");
human.send(JSON.stringify({ type: "join-room", code: "PATIO" }));
await waitFor(() => fromHuman.some((m) => m.type === "room-joined"), 5000, "room-joined");

const received = [];
const bot = new Bot({ token: created.token, baseUrl });
const transport = await createWeriftTransport();
const voice = new Voice(bot, {
  transport,
  onTrackReceived: (peerId, track) => received.push({ peerId, track }),
});

// The browser peer: it only receives, never offers and never sends a track.
const pc = new RTCPeerConnection({ iceServers: [] });
const pending = [];
let frames = 0;
const sinks = [];
let signaling = true;

pc.onicecandidate = ({ candidate }) => {
  if (candidate)
    human.send(
      JSON.stringify({
        type: "signal",
        to: botId,
        signal: { type: "candidate", candidate: candidate.toJSON() },
      }),
    );
};
pc.ontrack = ({ track }) => {
  if (track.kind !== "video") return;
  const sink = new nonstandard.RTCVideoSink(track);
  sink.onframe = () => {
    frames += 1;
  };
  sinks.push(sink);
};

/** Answers the bot's offers and feeds the candidates, the way the client does. */
const signalLoop = (async () => {
  while (signaling) {
    for (const message of fromHuman.splice(0)) {
      if (message.type !== "signal" || message.from !== botId) {
        if (message.type !== "signal") fromHuman.push(message);
        continue;
      }
      const signal = message.signal;
      if (signal.type === "offer") {
        await pc.setRemoteDescription(signal.description ?? { type: "offer", sdp: signal.sdp });
        for (const candidate of pending.splice(0))
          await pc.addIceCandidate(candidate).catch(() => undefined);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        human.send(
          JSON.stringify({
            type: "signal",
            to: botId,
            signal: { type: "answer", description: answer },
          }),
        );
        continue;
      }
      if (signal.type === "candidate") {
        if (pc.remoteDescription)
          await pc.addIceCandidate(signal.candidate).catch(() => undefined);
        else pending.push(signal.candidate);
      }
    }
    await new Promise((r) => setTimeout(r, 25));
  }
})();

// I420 frame: Y (width × height) + U and V (a quarter each) = 1.5 bytes/pixel.
const width = 160;
const height = 120;
const frame = new Uint8ClampedArray(width * height * 1.5);
const videoSource = transport.createVideoSource();
const videoTrack = videoSource.createTrack();
let painting = null;
const startFrames = () => {
  let tone = 16;
  painting = setInterval(() => {
    frame.fill(tone);
    tone = tone === 16 ? 235 : 16;
    videoSource.onFrame({ width, height, data: frame });
  }, 100);
};
const stopFrames = () => {
  if (painting) clearInterval(painting);
  painting = null;
};

try {
  await bot.start();
  await voice.join("PATIO");
  await waitFor(() => pc.connectionState === "connected", 20_000, "the mesh to close");

  await new Promise((r) => setTimeout(r, 1500));
  check("before publishing, no frame arrives", frames === 0, `${frames} frame(s)`);

  // Publishing forces the renegotiation; the frames start crossing.
  await voice.publish(videoTrack);
  startFrames();
  const withPicture = await waitFor(() => frames >= 3, 20_000, "the frames to arrive");
  check("the person receives an actual picture", Boolean(withPicture), `${frames} frames`);

  await voice.publish(null);
  stopFrames();
  const before = frames;
  await new Promise((r) => setTimeout(r, 2000));
  check("after stopping, the frames stop", frames - before <= 2, `${before} → ${frames}`);

  await voice.publish(videoTrack);
  startFrames();
  const resumed = await waitFor(() => frames > before + 2, 20_000, "the frames to come back");
  check("publishing again works", Boolean(resumed), `${frames} frames`);

  check(
    "the bot received no media from anyone",
    received.length === 0,
    `${received.length} track(s)`,
  );
} finally {
  signaling = false;
  stopFrames();
  for (const sink of sinks) sink.stop();
  voice.leave();
  pc.close();
  human.close();
  transport.close();
  await bot.stop();
  await new Promise((r) => setTimeout(r, 100));
  await signalLoop.catch(() => undefined);
  await server.close();
  rmSync(dir, { recursive: true, force: true });
}

const passed = checks.filter(Boolean).length;
console.log(`\nVideo: ${passed}/${checks.length} checks passed`);
process.exit(passed === checks.length ? 0 : 1);
