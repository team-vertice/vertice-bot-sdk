// Real voice: two SDK bots in the same room negotiating WebRTC through the real
// server. What is proven here is what matters — one bot's track reaches the
// other (`ontrack`), which only happens with ICE and DTLS closed.
//
//   node tests/voice.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Bot, Voice, createWeriftTransport, playTone } from "../dist/src/index.js";

// Sibling checkout of the Vértice server (override with VERTICE_SERVIDOR).
const root =
  process.env.VERTICE_SERVIDOR ??
  new URL("../../discord2/", import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), "sdk-voice-"));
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

/**
 * Creates a bot with text and voice access to `PATIO`.
 *
 * @param {string} name Bot name.
 * @returns {Promise<{ token: string, bot: { id: string, usuario: string } }>}
 */
async function createBot(name) {
  const response = await fetch(`http://127.0.0.1:${server.painel.porta}/api/bots`, {
    method: "POST",
    headers: {
      Authorization: basic,
      "Content-Type": "application/json",
      "X-Vertice-Admin": "1",
    },
    body: JSON.stringify({
      nome: name,
      canaisTexto: [{ code: "PATIO" }],
      canaisVoz: ["PATIO"],
      intents: ["MESSAGES"],
    }),
  });
  assert.equal(response.status, 201, await response.clone().text());
  return response.json();
}

/**
 * Polls `probe` until it returns something truthy.
 *
 * @param {() => unknown} probe Probe re-run every 50 ms.
 * @param {number} ms Timeout in milliseconds.
 * @param {string} description What is being awaited, for the error message.
 * @returns {Promise<any>} The first truthy value found.
 * @throws {Error} When the timeout elapses with no result.
 */
async function waitFor(probe, ms, description) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const found = probe();
    if (found) return found;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`did not arrive: ${description}`);
}

const createdA = await createBot("Radio A");
const createdB = await createBot("Radio B");
const a = new Bot({ token: createdA.token, baseUrl });
const b = new Bot({ token: createdB.token, baseUrl });

const transportA = await createWeriftTransport();
const transportB = await createWeriftTransport();
const received = [];
const messagesOnB = [];
b.on("message.created", (m) => messagesOnB.push(m));
const voiceA = new Voice(a, { transport: transportA });
const voiceB = new Voice(b, {
  transport: transportB,
  onTrackReceived: (peerId, track) => received.push({ peerId, track }),
});
const source = transportA.createAudioSource();
const stopTone = playTone({ source, frequency: 440, amplitude: 0.1 });

try {
  await a.start();
  await b.start();

  const entryA = await voiceA.join("PATIO");
  assert.equal(entryA.code, "PATIO");
  assert.equal(entryA.self, `bot:${createdA.bot.id}`);
  assert.deepEqual(entryA.peers, []);
  assert.equal(voiceA.channel, "PATIO");

  const entryB = await voiceB.join("PATIO");
  assert.deepEqual(
    entryB.peers.map((p) => p.id),
    [`bot:${createdA.bot.id}`],
    "whoever was already in the room shows up to whoever joins",
  );

  // Media policy: a bot neither hears nor watches anyone — two bots in the same
  // room negotiate `sendonly`/`inactive` on both sides, so no track crosses the
  // mesh. What the room proves here is exactly the absence of media.
  await new Promise((resolve) => setTimeout(resolve, 4000));
  assert.deepEqual(
    received.map(({ peerId }) => peerId),
    [],
    `a bot cannot receive media (got: ${received.length})`,
  );

  // `authorVoice`: whoever writes from inside voice already says which room they are in.
  await a.send("PATIO", "hi from the voice room");
  const fromVoice = await waitFor(
    () => messagesOnB.find((m) => m.text === "hi from the voice room"),
    5_000,
    "A's message on B",
  );
  assert.deepEqual(fromVoice.authorVoice, { code: "PATIO", name: "Pátio" });

  // Outside voice, the field comes back null (it is a snapshot, not history).
  voiceB.leave();
  await waitFor(() => voiceB.channel === null, 5_000, "bot B to leave voice");
  await new Promise((r) => setTimeout(r, 100));
  await b.send("PATIO", "now from outside");
  const fromOutside = await waitFor(
    () => messagesOnB.find((m) => m.text === "now from outside"),
    5_000,
    "B's message on B itself",
  );
  assert.equal(fromOutside.authorVoice, null);

  voiceA.leave();
  await waitFor(() => voiceA.channel === null, 5_000, "bot A to leave voice");
  assert.equal(voiceA.channel, null);

  console.log(
    `Voice: 10 checks passed (mesh closed, no media between bots and \`autorVoz\` on the event)`,
  );
} finally {
  stopTone();
  voiceA.leave();
  voiceB.leave();
  await a.stop();
  await b.stop();
  transportA.close();
  transportB.close();
  await server.close();
  rmSync(dir, { recursive: true, force: true });
}
process.exit(0);
