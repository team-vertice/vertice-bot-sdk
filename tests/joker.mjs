// Wildcard grant (`"*"`): the bot is allowed in every text channel, including
// the ones created **after** the discovery. A human creates a text room and
// types a command there; the bot must see it (the room is not in the discovery)
// and answer in that very room.
//
//   node testes/curinga.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Bot } from "../dist/src/index.js";

// Sibling checkout of the Vértice server (override with VERTICE_SERVIDOR).
const root =
  process.env.VERTICE_SERVIDOR ??
  new URL("../../discord2/", import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), "sdk-wildcard-"));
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

/** Waits for a value inside an array that already arrived (or throws). */
async function waitFor(list, probe, ms, description) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const found = list.find(probe);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 25));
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
      nome: "Curinga",
      canaisTexto: [{ code: "*", prefixo: "!" }],
      intents: ["MESSAGES"],
    }),
  })
).json();
assert.deepEqual(
  created.bot.canaisTexto.map((channel) => channel.code),
  ["*"],
  "the panel keeps the wildcard",
);

const bot = new Bot({ token: created.token, baseUrl });
bot.command("ping", { descricao: "answers pong" }, async ({ reply }) => {
  await reply("pong");
});

// The person: an account (a text room is only created by an account) on a raw socket.
const fromHuman = [];
// Global WebSocket (Node 22+), the same one the SDK uses: no dependency here.
const human = new WebSocket(`ws://127.0.0.1:${server.port}`);
human.addEventListener("message", (event) =>
  fromHuman.push(JSON.parse(String(event.data))),
);
await new Promise((r) => human.addEventListener("open", r, { once: true }));
human.send(JSON.stringify({ type: "cliente", protocolo: 1, versao: "teste" }));
await waitFor(fromHuman, (m) => m.type === "session", 5_000, "session");
human.send(
  JSON.stringify({ type: "register", username: "roteirista", password: "senha-boa-123" }),
);
await waitFor(fromHuman, (m) => m.type === "auth", 5_000, "auth");
await waitFor(fromHuman, (m) => m.type === "authenticated", 5_000, "authenticated");

try {
  await bot.start();
  const discovery = bot.channels.texto.map((channel) => channel.code);
  assert.ok(discovery.includes("*"), "discovery must bring the wildcard");

  // The room is born after `start()`: the bot does not know it from discovery.
  human.send(JSON.stringify({ type: "create-room", name: "Oficina", kind: "texto" }));
  const createdRoom = await waitFor(
    fromHuman,
    (m) => m.type === "room-created" && m.name === "Oficina",
    5_000,
    "room-created",
  );
  const room = createdRoom.code;
  assert.equal(
    bot.channels.texto.some((channel) => channel.code === room),
    false,
    "the test room cannot be in the discovery",
  );

  human.send(JSON.stringify({ type: "chat:enviar", texto: "!ping", idLocal: "p1" }));
  const response = await waitFor(
    fromHuman,
    (m) => m.type === "chat:mensagem" && m.mensagem?.texto === "pong",
    8_000,
    "the bot reply in the new room",
  );
  assert.equal(response.sala, room, "the reply goes to the room of the command");
  assert.equal(response.mensagem.autorBot, true);

  console.log("Wildcard: 5 checks passed (command in a room created after start)");
} finally {
  await bot.stop();
  human.close();
  await server.close();
  rmSync(dir, { recursive: true, force: true });
}
process.exit(0);
