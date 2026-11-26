// Smoke test of the SDK against the real server: two bots in the same channel,
// one answers the other's command. No client, no browser — just the package as
// it is published (`dist/`).
//
//   node testes/fumaca.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Bot, toneWav } from "../dist/src/index.js";

// Sibling checkout of the Vértice server (override with VERTICE_SERVIDOR).
const root =
  process.env.VERTICE_SERVIDOR ??
  new URL("../../discord2/", import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), "sdk-bots-"));
process.env.VERTICE_CHAT_DADOS = dir;
process.env.VERTICE_AUTH = "servidor";
process.env.VERTICE_JWT_SEGREDO = "segredo-de-teste-com-mais-de-32-caracteres";
process.env.VERTICE_ADMIN_PORT = "0";
process.env.VERTICE_ADMIN_SENHA = "senha-do-painel-123";
delete process.env.DATABASE_URL;
delete process.env.VERTICE_CHAT_S3_ENDPOINT;

const { startVerticeServer } = await import(join(root, "server/server.js"));
const server = await startVerticeServer({ port: 0, chat: { dados: dir } });
const basic = `Basic ${Buffer.from("admin:senha-do-painel-123").toString("base64")}`;
/**
 * Calls the admin panel API with the test admin credentials.
 *
 * @param {string} path Path on the panel server (e.g. `/api/bots`).
 * @param {RequestInit} [options] Extra `fetch` options.
 * @returns {Promise<Response>} The panel response.
 */
const panel = (path, options = {}) =>
  fetch(`http://127.0.0.1:${server.painel.porta}${path}`, {
    ...options,
    headers: { Authorization: basic, ...(options.headers ?? {}) },
  });

/**
 * Creates a bot through the admin panel and returns the creation payload.
 *
 * @param {string} name Bot name; the server derives the login from it.
 * @returns {Promise<{ token: string, bot: { id: string, usuario: string } }>}
 */
async function createBot(name) {
  const response = await panel("/api/bots", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Vertice-Admin": "1" },
    body: JSON.stringify({
      nome: name,
      canaisTexto: [{ code: "PATIO", prefixo: "!" }],
      intents: ["MESSAGES"],
    }),
  });
  assert.equal(response.status, 201, await response.clone().text());
  return response.json();
}

/**
 * Waits for an event that satisfies the predicate inside the list that has
 * already arrived.
 *
 * @param {unknown[]} list Events collected so far.
 * @param {(item: any) => unknown} probe Predicate applied to every item.
 * @param {number} [ms] Timeout in milliseconds.
 * @returns {Promise<any>} The first matching event.
 * @throws {Error} When no event matches before the timeout.
 */
async function waitFor(list, probe, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const found = list.find(probe);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("the expected event did not arrive");
}

const createdA = await createBot("Eco");
const createdB = await createBot("Rádio");
const receivedA = [];
const receivedB = [];
const deletedA = [];
const mentionsA = [];
const readyA = [];

const a = new Bot({ token: createdA.token, baseUrl: `http://127.0.0.1:${server.port}`, log: (l) => console.log("[A]", l) });
const b = new Bot({ token: createdB.token, baseUrl: `http://127.0.0.1:${server.port}`, log: (l) => console.log("[B]", l) });
a.on("message.created", (m) => receivedA.push(m));
b.on("message.created", (m) => receivedB.push(m));
a.on("message.deleted", (d) => deletedA.push(d));
a.on("mention", (m) => mentionsA.push(m));
a.on("ready", (d) => readyA.push(d));
let lastReply = null;
a.command("ping", { description: "responds pong" }, async ({ reply }) => {
  lastReply = await reply("pong");
});

try {
  await a.start();
  await b.start();
  assert.equal(a.bot?.username, "eco");
  assert.equal(a.state, "ready");
  assert.deepEqual(a.channels?.text.map((c) => c.code), ["PATIO"]);

  // B sends the command; A receives it as a bot message and replies.
  const command = await b.send("PATIO", "!ping");
  assert.equal(command.text, "!ping");
  assert.equal(command.authorIsBot, true);

  const seenByA = await waitFor(receivedA, (m) => m.text === "!ping");
  assert.equal(seenByA.authorId, createdB.bot.id, "A recognises the bot author");
  assert.equal(seenByA.room, "PATIO");

  // The reply exists and belongs to bot A — but it does not come back as an
  // event: the channel has a `!` prefix, so only messages that start with it
  // are delivered to the bot.
  await waitFor([() => lastReply], (fn) => fn() !== null);
  assert.equal(lastReply.text, "pong");
  assert.equal(lastReply.room, "PATIO");
  assert.equal(lastReply.authorIsBot, true);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(receivedB.filter((m) => m.text === "pong").length, 0);
  assert.equal(receivedA.filter((m) => m.text === "pong").length, 0);

  // A does not run its own commands: exactly one "pong" in the history.
  const history = await a.history("PATIO");
  assert.equal(history.messages.filter((m) => m.text === "pong").length, 1);

  // Deleting the command (B's) reaches A as `message.deleted`.
  await b.delete("PATIO", command.id);
  const deleted = await waitFor(deletedA, (d) => d.id === command.id);
  assert.equal(deleted.room, "PATIO");

  // What the bot announces goes in `identify`: the client uses it for autocomplete.
  const ready = readyA[0];
  assert.ok(ready, "the ready event must have arrived");
  assert.deepEqual(ready.commands, [
    { name: "ping", description: "responds pong" },
  ]);

  // ---- mention: in a channel with a prefix, `@eco` arrives even without the `!`
  await b.send("PATIO", "@eco are you there");
  const called = await waitFor(mentionsA, (m) => m.text === "@eco are you there");
  assert.equal(called.authorId, createdB.bot.id);
  assert.equal(called.room, "PATIO");
  assert.equal(
    receivedA.filter((m) => m.text === "@eco are you there").length,
    0,
    "a channel with a prefix does not deliver the plain message, only the mention",
  );

  // ---- voice message: audio generated, sent and downloaded back
  const wav = toneWav({ seconds: 0.3, frequency: 440 });
  const note = await a.sendVoice("PATIO", wav, { name: "recado.wav" });
  assert.equal(note.kind, "voz");
  assert.equal(note.attachment.mime, "audio/wav");
  assert.equal(note.attachment.size, wav.length);

  const inHistory = (await b.history("PATIO")).messages.find((m) => m.id === note.id);
  assert.equal(inHistory.kind, "voz", "the voice message stays in the history");

  const downloaded = await fetch(new URL(note.attachment.url, `http://127.0.0.1:${server.port}`));
  assert.equal(downloaded.status, 200);
  const bytes = new Uint8Array(await downloaded.arrayBuffer());
  assert.deepEqual(bytes, wav, "the audio comes back the same as it was sent");

  console.log("SDK: 25 checks passed");
} finally {
  await a.stop();
  await b.stop();
  await server.close();
  rmSync(dir, { recursive: true, force: true });
}
process.exit(0);
