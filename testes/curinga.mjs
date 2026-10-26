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
const raiz =
  process.env.VERTICE_SERVIDOR ??
  new URL("../../discord2/", import.meta.url).pathname;
const pasta = mkdtempSync(join(tmpdir(), "sdk-curinga-"));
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

/** Waits for a value inside an array that already arrived (or throws). */
async function esperar(lista, teste, ms, descricao) {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    const achado = lista.find(teste);
    if (achado) return achado;
    await new Promise((r) => setTimeout(r, 25));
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
      nome: "Curinga",
      canaisTexto: [{ code: "*", prefixo: "!" }],
      intents: ["MESSAGES"],
    }),
  })
).json();
assert.deepEqual(
  criado.bot.canaisTexto.map((canal) => canal.code),
  ["*"],
  "o painel guarda o curinga",
);

const bot = new Bot({ token: criado.token, baseUrl });
bot.command("ping", { descricao: "responde pong" }, async ({ responder }) => {
  await responder("pong");
});

// A pessoa: conta (sala de texto só é criada por conta) num socket cru.
const doHumano = [];
// Global WebSocket (Node 22+), the same one the SDK uses: no dependency here.
const humano = new WebSocket(`ws://127.0.0.1:${servidor.port}`);
humano.addEventListener("message", (evento) =>
  doHumano.push(JSON.parse(String(evento.data))),
);
await new Promise((r) => humano.addEventListener("open", r, { once: true }));
humano.send(JSON.stringify({ type: "cliente", protocolo: 1, versao: "teste" }));
await esperar(doHumano, (m) => m.type === "session", 5_000, "session");
humano.send(
  JSON.stringify({ type: "register", username: "roteirista", password: "senha-boa-123" }),
);
await esperar(doHumano, (m) => m.type === "auth", 5_000, "auth");
await esperar(doHumano, (m) => m.type === "authenticated", 5_000, "authenticated");

try {
  await bot.start();
  const descoberta = bot.canais.texto.map((canal) => canal.code);
  assert.ok(descoberta.includes("*"), "a descoberta precisa trazer o curinga");

  // A sala nasce depois do `start()`: o bot não a conhece da descoberta.
  humano.send(JSON.stringify({ type: "create-room", name: "Oficina", kind: "texto" }));
  const criada = await esperar(
    doHumano,
    (m) => m.type === "room-created" && m.name === "Oficina",
    5_000,
    "room-created",
  );
  const sala = criada.code;
  assert.equal(
    bot.canais.texto.some((canal) => canal.code === sala),
    false,
    "a sala do teste não pode estar na descoberta",
  );

  humano.send(JSON.stringify({ type: "chat:enviar", texto: "!ping", idLocal: "p1" }));
  const resposta = await esperar(
    doHumano,
    (m) => m.type === "chat:mensagem" && m.mensagem?.texto === "pong",
    8_000,
    "a resposta do bot na sala nova",
  );
  assert.equal(resposta.sala, sala, "a resposta vai para a sala do comando");
  assert.equal(resposta.mensagem.autorBot, true);

  console.log("Curinga: 5 verificações passaram (comando em sala criada depois)");
} finally {
  await bot.stop();
  humano.close();
  await servidor.close();
  rmSync(pasta, { recursive: true, force: true });
}
process.exit(0);
