// The bot talking to a **browser** client, not to another bot.
//
// The browser sends SDP in `description` (client/src/types/signaling.ts) and the
// bot contract speaks `sdp` (server/bots/README.md). This script proves both
// sides: first with a fake transport (both formats, both directions) and then
// end to end, with a real "client" on wrtc — the bot's offer arrives in the
// browser format, the browser answers, and the 440 Hz tone comes out on the
// other side (peak > 0, that is: not silence).
//
//   npm run build && node tests/voice-cliente.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import wrtc from "@roamhq/wrtc";
import { Bot, Voice, createWeriftTransport, playTone } from "../dist/src/index.js";

const { RTCPeerConnection, nonstandard } = wrtc;

// ---- 1. Unit: both SDP names, with a fake transport and a fake bot ----------

/**
 * Builds a minimal {@link Bot} stand-in: it records actions and lets the test
 * emit gateway events by hand.
 *
 * @returns {object} A fake bot with `emit`, `setState` and the recorded actions.
 */
function fakeBot() {
  const listeners = new Map();
  const actions = [];
  let onStateChange = null;
  return {
    actions,
    iceServers: [],
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(fn);
      return this;
    },
    onStateChange(fn) {
      onStateChange = fn;
      return this;
    },
    setState(state) {
      onStateChange?.(state);
    },
    act(type, data) {
      actions.push({ type, ...data });
    },
    emit(name, data) {
      for (const fn of listeners.get(name) ?? []) fn(data);
    },
    signals: () => actions.filter((action) => action.type === "voice.signal"),
  };
}

/**
 * Builds a transport stand-in whose connections record the descriptions they
 * receive, so the test can assert what the mesh applied.
 *
 * @returns {object} A fake transport exposing the connections it created.
 */
function fakeTransport() {
  const connections = [];
  return {
    connections,
    createConnection() {
      const connection = {
        signalingState: "stable",
        localDescription: null,
        remoteDescription: null,
        transceivers: [],
        addTransceiver(kind, options) {
          this.transceivers.push({
            kind,
            direction: options?.direction ?? "sendrecv",
            sender: { track: null, replaceTrack: async () => undefined },
          });
        },
        getTransceivers() {
          return this.transceivers;
        },
        createOffer: async () => ({ type: "offer", sdp: "v=0 bot offer" }),
        createAnswer: async () => ({ type: "answer", sdp: "v=0 bot answer" }),
        async setLocalDescription(description) {
          this.localDescription = description;
          this.signalingState =
            description.type === "offer" ? "have-local-offer" : "stable";
        },
        async setRemoteDescription(description) {
          this.remoteDescription = description;
        },
        async addIceCandidate() {},
        close() {
          this.closed = true;
        },
        onicecandidate: null,
        ontrack: null,
      };
      connections.push(connection);
      return connection;
    },
    createAudioSource: () => ({ createTrack: () => ({ id: "track" }) }),
    close() {},
  };
}

/**
 * Wires a {@link Voice} to the fake bot and the fake transport, capturing logs.
 *
 * @returns {{ bot: object, transport: object, logs: string[], voice: import("../dist/src/index.js").Voice }}
 */
function fakeVoice() {
  const bot = fakeBot();
  const transport = fakeTransport();
  const logs = [];
  const voice = new Voice(bot, {
    transport,
    track: { id: "track" },
    log: (line) => logs.push(line),
  });
  return { bot, transport, logs, voice };
}

/**
 * Waits for a signal the fake bot has already sent that matches `probe`.
 *
 * @param {object} bot Fake bot to inspect.
 * @param {(signal: any) => unknown} probe Predicate applied to every signal.
 * @param {number} [ms] Timeout in milliseconds.
 * @returns {Promise<any>} The first matching signal.
 * @throws {Error} When the bot sends no matching signal in time.
 */
const waitForSignal = async (bot, probe, ms = 1000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const found = bot.signals().find(probe);
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("the bot sent no signal at all");
};

{
  // The bot offers: `sdp` for the bot contract, `description` for the browser.
  const { bot, transport, logs } = fakeVoice();
  bot.emit("voice.joined", { code: "PATIO", name: "Pátio", self: "bot:1", peers: [] });
  bot.emit("voice.peer.joined", { id: "pessoa-1", name: "Ana" });
  const offer = await waitForSignal(bot, (signal) => signal.signal.type === "offer");
  assert.equal(offer.to, "pessoa-1");
  assert.equal(offer.signal.sdp, "v=0 bot offer", "the bot contract stays on `sdp`");
  assert.equal(
    offer.signal.description?.sdp,
    "v=0 bot offer",
    "the browser client reads `description`",
  );
  assert.equal(offer.signal.description?.type, "offer");
  assert.equal(transport.connections.length, 1);
  assert.deepEqual(logs.filter((line) => line.includes("failed")), []);
  // Media policy: the bot speaks and does not listen. `inactive` on the other
  // two m-lines is what stops the browser from sending screen/screen audio to it.
  assert.deepEqual(
    transport.connections[0].transceivers.map((item) => item.direction),
    ["sendonly", "inactive", "inactive"],
    "the bot publishes on the microphone and receives on no m-line",
  );
}

{
  // The client offers in the browser format: the bot has to answer.
  const { bot, transport, logs } = fakeVoice();
  bot.emit("voice.signal", {
    from: "pessoa-2",
    signal: {
      type: "offer",
      description: { type: "offer", sdp: "v=0 browser offer" },
    },
  });
  const answer = await waitForSignal(
    bot,
    (signal) => signal.signal.type === "answer",
  );
  assert.equal(answer.to, "pessoa-2");
  assert.equal(answer.signal.sdp, "v=0 bot answer");
  assert.equal(answer.signal.description?.sdp, "v=0 bot answer");
  assert.equal(
    transport.connections[0].remoteDescription?.sdp,
    "v=0 browser offer",
    "the browser offer must reach setRemoteDescription",
  );
  assert.deepEqual(logs.filter((line) => line.includes("failed")), []);
}

{
  // The browser's answer also arrives in `description`.
  const { bot, transport, logs } = fakeVoice();
  bot.emit("voice.joined", { code: "PATIO", name: "Pátio", self: "bot:1", peers: [] });
  bot.emit("voice.peer.joined", { id: "pessoa-3", name: "Bia" });
  bot.emit("voice.signal", {
    from: "pessoa-3",
    signal: {
      type: "answer",
      description: { type: "answer", sdp: "v=0 browser answer" },
    },
  });
  const end = Date.now() + 500;
  let connection;
  while (!connection && Date.now() < end) {
    connection = transport.connections.find((item) => item.remoteDescription);
    if (!connection) await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(
    connection?.remoteDescription?.sdp,
    "v=0 browser answer",
    "the browser answer must reach setRemoteDescription",
  );
  assert.deepEqual(logs.filter((line) => line.includes("failed")), []);
}

console.log(
  "Signal format: 3 checks passed (sdp + description, in both directions)",
);

{
  // The gateway dropped: the seat in the room is gone (the server releases it
  // when the socket closes). `voice.channel` must go back to null, otherwise
  // `join` answers "already in …" forever.
  const { bot, transport, voice } = fakeVoice();
  bot.emit("voice.joined", { code: "PATIO", name: "Pátio", self: "bot:1", peers: [] });
  bot.emit("voice.peer.joined", { id: "pessoa-4", name: "Caio" });
  assert.equal(voice.channel, "PATIO");
  assert.equal(transport.connections.length, 1);
  bot.setState("reconnecting");
  assert.equal(voice.channel, null, "the bot must release the room when the gateway drops");
  assert.equal(transport.connections[0].closed, true, "the old connections must close");

  // And joining again works.
  const entry = voice.join("PATIO");
  bot.emit("voice.joined", { code: "PATIO", name: "Pátio", self: "bot:2", peers: [] });
  assert.equal((await entry).code, "PATIO");
  assert.equal(voice.channel, "PATIO");
}

console.log("Reconnection: the voice seat is released and `join` works again");

{
  // Two quick `join()` calls: the first is superseded and the second waits for
  // `voice.joined`. Neither may hang (the old timer used to drop the new one).
  const { bot, voice } = fakeVoice();
  const first = voice.join("PATIO").then(() => "ok", (error) => error.message);
  const second = voice.join("PATIO").then(() => "ok", (error) => error.message);
  assert.equal(await first, "Another voice join was requested before this one.");
  bot.emit("voice.joined", { code: "PATIO", name: "Pátio", self: "bot:1", peers: [] });
  assert.equal(await second, "ok");
}

console.log("Simultaneous joins: the old one is refused and the new one finishes");

// ---- 2. End to end: bot ↔ "browser" with real audio -------------------------

// Sibling checkout of the Vértice server (override with VERTICE_SERVIDOR).
const root =
  process.env.VERTICE_SERVIDOR ??
  new URL("../../discord2/", import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), "sdk-voice-client-"));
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

const created = await (
  await fetch(`http://127.0.0.1:${server.painel.porta}/api/bots`, {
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

const fromHuman = [];
/**
 * Waits for a message from the server that matches `probe`, newest first.
 *
 * @param {(message: any) => unknown} probe Predicate applied to each message.
 * @param {number} [ms] Timeout in milliseconds.
 * @returns {Promise<any>} The most recent matching message.
 * @throws {Error} When nothing matches before the timeout.
 */
const waitFromHuman = async (probe, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const found = [...fromHuman].reverse().find(probe);
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("the expected server event did not arrive");
};

// The "browser": joins as a guest, exactly like the real client.
const human = new WebSocket(baseUrl.replace("http", "ws"));
human.addEventListener("message", (event) =>
  fromHuman.push(JSON.parse(String(event.data))),
);
await new Promise((ok, fail) => {
  human.addEventListener("open", ok, { once: true });
  human.addEventListener("error", fail, { once: true });
});
human.send(JSON.stringify({ type: "cliente", protocolo: 1, versao: "teste" }));
await waitFromHuman((m) => m.type === "session");
human.send(JSON.stringify({ type: "guest", name: "Ouvinte" }));
await waitFromHuman((m) => m.type === "authenticated");
human.send(JSON.stringify({ type: "join-room", code: "PATIO" }));
await waitFromHuman((m) => m.type === "room-joined");

const bot = new Bot({ token: created.token, baseUrl });
const transport = await createWeriftTransport();
const source = transport.createAudioSource();
const voice = new Voice(bot, { transport, track: source.createTrack() });
const botId = `bot:${created.bot.id}`;

const pc = new RTCPeerConnection({ iceServers: [] });
const pendingCandidates = [];
let peak = 0;
let receivedTrack = false;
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
  if (track.kind !== "audio") return;
  receivedTrack = true;
  const sink = new nonstandard.RTCAudioSink(track);
  sink.ondata = ({ samples }) => {
    for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  };
};

const stopTone = playTone({ source, frequency: 440, amplitude: 0.1 });

try {
  await bot.start();
  const entry = await voice.join("PATIO");
  assert.equal(entry.code, "PATIO");
  assert.equal(
    entry.peers.length,
    1,
    "the guest is the peer that was already in the room",
  );

  // The bot's offer must arrive under both names — that is what the browser reads.
  const signal = await waitFromHuman(
    (m) => m.type === "signal" && m.signal?.type === "offer",
  );
  assert.equal(signal.from, botId);
  assert.ok(signal.signal.sdp, "the bot contract stays on `sdp`");
  assert.ok(signal.signal.description?.sdp, "the browser reads `description.sdp`");

  // The client applies it the same way `pares.ts` does: `signal.description`.
  await pc.setRemoteDescription(signal.signal.description);
  for (const candidate of pendingCandidates.splice(0))
    await pc.addIceCandidate(candidate).catch(() => undefined);
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  // And it answers in the browser format: `{ type: "answer", description }`.
  human.send(
    JSON.stringify({
      type: "signal",
      to: botId,
      signal: { type: "answer", description: answer },
    }),
  );

  // The bot's candidates arrive in `candidate`, the same on both sides.
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    for (const message of fromHuman.splice(0)) {
      if (message.type !== "signal" || message.from !== botId) {
        fromHuman.push(message);
        continue;
      }
      if (message.signal?.type !== "candidate") continue;
      if (pc.remoteDescription)
        await pc.addIceCandidate(message.signal.candidate).catch(() => undefined);
      else pendingCandidates.push(message.signal.candidate);
    }
    if (pc.connectionState === "connected" && peak > 0) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  assert.equal(
    pc.connectionState,
    "connected",
    "the bot ↔ browser mesh must close",
  );
  assert.ok(receivedTrack, "the browser must receive the bot's track");
  assert.ok(peak > 0, `the bot's audio must come out on the other side (peak ${peak})`);
  console.log(
    `Browser ↔ bot: ICE/DTLS closed and audio arriving (peak ${peak})`,
  );
} finally {
  stopTone();
  voice.leave();
  void bot.stop();
  pc.close();
  human.close();
  transport.close();
  await new Promise((resolve) => setTimeout(resolve, 100));
  await server.close();
  rmSync(dir, { recursive: true, force: true });
}

console.log("Bot voice with the browser client: everything passed");
process.exit(0);
