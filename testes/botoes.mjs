// Buttons on the bot card: a bot announces the array, a person (plain socket,
// like the client) receives it on `peer-joined` and clicks; the click reaches
// the bot as `interaction.created`, and swapping the list through the SDK
// notifies the room.
//
//   node testes/botoes.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Bot, Voice, createWeriftTransport } from "../dist/src/index.js";

const root =
  process.env.VERTICE_SERVIDOR ??
  new URL("../../discord2/", import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), "sdk-buttons-"));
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

/** A "person": a plain socket, like the browser client. */
async function joinAsPerson() {
  const received = [];
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}`);
  ws.addEventListener("message", (event) => received.push(JSON.parse(String(event.data))));
  await new Promise((r) => ws.addEventListener("open", () => r(), { once: true }));
  const send = (message) => ws.send(JSON.stringify(message));
  send({ type: "cliente", protocolo: 1, versao: "teste" });
  await waitFor(() => received.some((m) => m.type === "session"), 5000, "session");
  send({ type: "register", username: "maicon", password: "senha-boa-123" });
  await waitFor(() => received.some((m) => m.type === "auth"), 5000, "auth");
  await waitFor(() => received.some((m) => m.type === "authenticated"), 5000, "authenticated");
  send({ type: "join-room", code: "PATIO" });
  await waitFor(() => received.some((m) => m.type === "room-joined"), 5000, "room-joined");
  return { ws, send, received };
}

const SVG = '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>';
const BUTTONS = [
  { action: "tocar", Icone: SVG, actionText: "Tocar", styles: "background:#1f2937;color:#c7f277" },
  {
    texto: "interactive text example [abrir] and more [fechar]",
    actions: {
      abrir: { action: "pedir", Icone: SVG, actionText: "Pedir" },
      fechar: { action: "encerrar", actionText: "Encerrar" },
    },
  },
];

const response = await fetch(`http://127.0.0.1:${server.painel.porta}/api/bots`, {
  method: "POST",
  headers: { Authorization: basic, "Content-Type": "application/json", "X-Vertice-Admin": "1" },
  body: JSON.stringify({
    nome: "Bot dos Botões",
    canaisTexto: [{ code: "PATIO" }],
    canaisVoz: ["PATIO"],
    intents: ["MESSAGES"],
  }),
});
assert.equal(response.status, 201, await response.clone().text());
const created = await response.json();

const clicks = [];
const bot = new Bot({ token: created.token, baseUrl, buttons: BUTTONS });
bot.on("interaction.created", (data) => clicks.push(data));

const transport = await createWeriftTransport();
const voice = new Voice(bot, { transport });
const person = await joinAsPerson();

try {
  await bot.start();
  await voice.join("PATIO");

  const card = await waitFor(
    () =>
      person.received
        .filter((m) => m.type === "peer-joined")
        .find((m) => m.peer?.id === `bot:${created.bot.id}`),
    15_000,
    "the bot card in the room",
  );
  const onCard = card.peer.botoes;
  const textItem = onCard.find((button) => button.texto);
  check(
    "the person sees the buttons on the bot card",
    onCard[0].action === "tocar" &&
      textItem?.texto === "interactive text example [abrir] and more [fechar]" &&
      JSON.stringify(Object.keys(textItem.actions)) === '["abrir","fechar"]',
    JSON.stringify(onCard),
  );

  person.send({
    type: "bot:acao",
    bot: created.bot.id,
    sala: "PATIO",
    action: "tocar",
  });
  const click = await waitFor(() => clicks[0], 10_000, "the interaction.created on the bot");
  check(
    "the click reaches the bot with the action and the author",
    click.action === "tocar" && click.autor === "maicon" && click.sala === "PATIO",
    JSON.stringify(click),
  );

  const outcome = await waitFor(
    () => person.received.find((m) => m.type === "bot:acao:resultado"),
    5_000,
    "the click result",
  );
  check("the person receives ok from the server", outcome.ok === true);

  // Swapping the buttons live: the room is notified without reconnecting.
  const before = person.received.length;
  bot.buttons([{ action: "pular", Icone: SVG, actionText: "Pular" }]);
  const updated = await waitFor(
    () =>
      person.received
        .slice(before)
        .find((m) => m.type === "peer-updated" && m.peer?.id === `bot:${created.bot.id}`),
    10_000,
    "the peer-updated with the new buttons",
  );
  check(
    "swapping the buttons through the SDK notifies the room",
    updated.peer.botoes.length === 1 && updated.peer.botoes[0].action === "pular",
    JSON.stringify(updated.peer.botoes),
  );

  // Action that no longer exists: the server refuses.
  const beforeError = person.received.length;
  person.send({ type: "bot:acao", bot: created.bot.id, sala: "PATIO", action: "tocar" });
  const refusal = await waitFor(
    () =>
      person.received
        .slice(beforeError)
        .find((m) => m.type === "bot:acao:resultado"),
    5_000,
    "the refusal",
  );
  check("an action outside the list is refused", refusal.ok === false, refusal.erro);
} finally {
  voice.leave();
  person.ws.close();
  transport.close();
  await bot.stop();
  await server.close();
  rmSync(dir, { recursive: true, force: true });
}

const passed = checks.filter(Boolean).length;
console.log(`\nButtons: ${passed}/${checks.length} checks passed`);
process.exit(passed === checks.length ? 0 : 1);
