// Reconnection of the gateway, without a server: a fake `WebSocket` plays the
// part of the network so each failure mode is deterministic.
//
// What it locks down:
//   1. a session that cannot be renewed (server HTTP down) keeps retrying —
//      it used to stop after a single attempt;
//   2. a refused socket keeps retrying with growing backoff;
//   3. a definitive code (4009) stops for good;
//   4. a drop after `ready` opens a new connection and reaches `ready` again;
//   5. `fechar()` wakes a `conectar()` sleeping in backoff and does not retry;
//   6. `fechar()` during the handshake settles and does not open another socket.
//
//   npm run build && node testes/gateway-reconexao.mjs
import assert from "node:assert/strict";
import { Gateway } from "../dist/src/gateway.js";

const espera = (ms) => new Promise((resolver) => setTimeout(resolver, ms));

/** How the fake socket behaves on construction. */
let modo = "falha";

/** Stand-in for the browser/Node WebSocket, driven by `modo`. */
class WebSocketFalso {
  static instancias = [];
  readyState = 0;
  enviados = [];
  #ouvintes = new Map();

  constructor(url) {
    this.url = url;
    WebSocketFalso.instancias.push(this);
    setTimeout(() => this.#abrir(), 0);
  }

  #abrir() {
    if (modo === "falha") {
      this.readyState = 3;
      this.#emitir("error", {});
      this.#emitir("close", { code: 1006, reason: "" });
      return;
    }
    if (modo === "recusa") {
      this.readyState = 3;
      this.#emitir("close", { code: 4009, reason: "sessao encerrada" });
      return;
    }
    if (modo === "mudo") {
      // Accepts the connection but never answers `hello`/`ready`.
      this.readyState = 1;
      return;
    }
    this.readyState = 1;
    this.#emitir("message", { data: JSON.stringify({ op: 10 }) });
    setTimeout(
      () =>
        this.#emitir("message", {
          data: JSON.stringify({ op: 0, t: "ready", d: {}, s: 1 }),
        }),
      0,
    );
  }

  #emitir(tipo, evento) {
    for (const ouvinte of this.#ouvintes.get(tipo) ?? []) ouvinte(evento);
  }

  addEventListener(tipo, ouvinte) {
    if (!this.#ouvintes.has(tipo)) this.#ouvintes.set(tipo, []);
    this.#ouvintes.get(tipo).push(ouvinte);
  }

  send(dados) {
    this.enviados.push(JSON.parse(dados));
  }

  close(codigo = 1000, motivo = "") {
    if (this.readyState === 3) return;
    this.readyState = 3;
    setTimeout(() => this.#emitir("close", { code: codigo, reason: motivo }), 0);
  }

  /** Simulates a network drop on an established connection. */
  derrubar() {
    this.readyState = 3;
    this.#emitir("close", { code: 1006, reason: "queda de rede" });
  }
}

globalThis.WebSocket = WebSocketFalso;

/**
 * Builds the options a `Gateway` needs, collecting its state changes.
 *
 * @param {object} [extra] Overrides, e.g. a failing `sessao`.
 * @returns {{ estados: string[], opcoes: object }}
 */
function montar(extra = {}) {
  const estados = [];
  const opcoes = {
    url: "ws://falso",
    intents: ["MESSAGES"],
    heartbeatMs: 30_000,
    comandos: [],
    sessao: async () => ({
      sessao: "s",
      expiraEm: Date.now() + 3_600_000,
      gateway: {},
    }),
    aoEvento: () => {},
    aoEstado: (estado, detalhe) =>
      estados.push(detalhe ? `${estado}: ${detalhe}` : estado),
    log: () => {},
    ...extra,
  };
  return { estados, opcoes };
}

/** Counts how many connection attempts the gateway started. */
const tentativas = (estados) => estados.filter((e) => e.startsWith("conectando")).length;


// 1. Session renewal fails: the loop must keep trying (it used to stop at one).
{
  WebSocketFalso.instancias = [];
  modo = "mudo";
  const { estados, opcoes } = montar({
    sessao: async () => {
      throw new Error("fetch failed");
    },
  });
  const gateway = new Gateway(opcoes);
  const resultado = gateway.conectar().catch((erro) => erro.message);
  await espera(3500);
  assert.ok(tentativas(estados) >= 3, `expected >=3 attempts, got ${tentativas(estados)}`);
  assert.ok(estados.filter((e) => e.startsWith("reconectando")).length >= 3);
  gateway.fechar();
  await resultado;
  console.log(`1. session failure: ${tentativas(estados)} attempts in 3.5s (was 1) OK`);
}

// 2. Socket refused: retries with backoff and no duplicated state.
{
  WebSocketFalso.instancias = [];
  modo = "falha";
  const { estados, opcoes } = montar();
  const gateway = new Gateway(opcoes);
  gateway.conectar().catch(() => {});
  await espera(3500);
  assert.ok(tentativas(estados) >= 3, `expected >=3 attempts, got ${tentativas(estados)}`);
  assert.equal(
    estados.filter((e) => e.startsWith("reconectando (falhou")).length,
    0,
    "no stray 'falhou' state",
  );
  gateway.fechar();
  console.log(`2. refused socket: ${tentativas(estados)} attempts in 3.5s OK`);
}

// 3. Definitive refusal (4009): one attempt, then `recusado`.
{
  WebSocketFalso.instancias = [];
  modo = "recusa";
  const { estados, opcoes } = montar();
  const gateway = new Gateway(opcoes);
  const erro = await gateway.conectar().then(() => null, (e) => e);
  assert.ok(erro, "conectar() should reject");
  await espera(1500);
  assert.equal(WebSocketFalso.instancias.length, 1, "must not open another socket");
  assert.equal(gateway.estado, "recusado");
  assert.ok(estados.some((e) => e.startsWith("recusado")));
  console.log(`3. refusal 4009: 1 attempt, state ${gateway.estado} OK`);
}

// 4. Drop after `ready`: opens a new connection and becomes ready again.
{
  WebSocketFalso.instancias = [];
  modo = "ok";
  const { estados, opcoes } = montar();
  const gateway = new Gateway(opcoes);
  await gateway.conectar();
  assert.equal(gateway.estado, "pronto");
  assert.equal(WebSocketFalso.instancias.length, 1);

  WebSocketFalso.instancias[0].derrubar();
  await espera(1800);
  assert.equal(WebSocketFalso.instancias.length, 2, "should open a second connection");
  assert.equal(gateway.estado, "pronto", "should be ready again");

  await Promise.all([gateway.conectar(), gateway.conectar()]);
  assert.equal(gateway.estado, "pronto");
  assert.equal(
    WebSocketFalso.instancias.length,
    2,
    "conectar() on a ready gateway must not open another socket",
  );

  gateway.fechar();
  const instancias = WebSocketFalso.instancias.length;
  await espera(1200);
  assert.equal(WebSocketFalso.instancias.length, instancias, "fechar() must not reconnect");
  assert.equal(gateway.estado, "encerrado");
  console.log(`4. drop after ready: reconnected and ready again (${estados.length} state changes) OK`);
}

// 5. `fechar()` during the backoff wakes the wait and stops.
{
  WebSocketFalso.instancias = [];
  modo = "falha";
  const { opcoes } = montar();
  const gateway = new Gateway(opcoes);
  const ciclo = gateway.conectar().then(() => "ok", (erro) => erro.message);
  await espera(1200);

  const inicio = Date.now();
  gateway.fechar();
  const resultado = await ciclo;
  const assentou = Date.now() - inicio;
  assert.ok(assentou < 500, "conectar() should settle quickly after fechar()");
  assert.equal(gateway.estado, "encerrado");

  const instancias = WebSocketFalso.instancias.length;
  await espera(1200);
  assert.equal(WebSocketFalso.instancias.length, instancias, "must not retry after fechar()");
  console.log(`5. fechar() in backoff: settled in ${assentou}ms, no new attempt OK (${resultado})`);
}

// 6. `fechar()` during the handshake: settles and does not open another socket.
{
  WebSocketFalso.instancias = [];
  modo = "mudo";
  const { opcoes } = montar();
  const gateway = new Gateway(opcoes);
  const ciclo = gateway.conectar().then(() => "ok", (erro) => erro.message);
  await espera(300);
  assert.equal(WebSocketFalso.instancias.length, 1);

  const inicio = Date.now();
  gateway.fechar();
  const resultado = await ciclo;
  const assentou = Date.now() - inicio;
  assert.ok(assentou < 500, "conectar() should settle quickly after fechar()");
  assert.equal(gateway.estado, "encerrado");

  await espera(1000);
  assert.equal(WebSocketFalso.instancias.length, 1, "must not open a socket after fechar()");
  console.log(`6. fechar() during handshake: settled in ${assentou}ms, state ${gateway.estado} OK (${resultado})`);
}

console.log("\ngateway reconnection: all scenarios passed");
process.exit(0);

