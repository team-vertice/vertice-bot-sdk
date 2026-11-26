// Reconnection of the gateway, without a server: a fake `WebSocket` plays the
// part of the network so each failure mode is deterministic.
//
// What it locks down:
//   1. a session that cannot be renewed (server HTTP down) keeps retrying —
//      it used to stop after a single attempt;
//   2. a refused socket keeps retrying with growing backoff;
//   3. a definitive code (4009) stops for good;
//   4. a drop after `ready` opens a new connection and reaches `ready` again;
//   5. `close()` wakes a `connect()` sleeping in backoff and does not retry;
//   6. `close()` during the handshake settles and does not open another socket.
//
//   npm run build && node testes/gateway-reconexao.mjs
import assert from "node:assert/strict";
import { Gateway } from "../dist/src/gateway.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** How the fake socket behaves on construction. */
let mode = "failure";

/** Stand-in for the browser/Node WebSocket, driven by `mode`. */
class FakeWebSocket {
  static instances = [];
  readyState = 0;
  sent = [];
  #listeners = new Map();

  constructor(url) {
    this.url = url;
    FakeWebSocket.instances.push(this);
    setTimeout(() => this.#open(), 0);
  }

  #open() {
    if (mode === "failure") {
      this.readyState = 3;
      this.#emit("error", {});
      this.#emit("close", { code: 1006, reason: "" });
      return;
    }
    if (mode === "refusal") {
      this.readyState = 3;
      this.#emit("close", { code: 4009, reason: "session closed" });
      return;
    }
    if (mode === "mute") {
      // Accepts the connection but never answers `hello`/`ready`.
      this.readyState = 1;
      return;
    }
    this.readyState = 1;
    this.#emit("message", { data: JSON.stringify({ op: 10 }) });
    setTimeout(
      () =>
        this.#emit("message", {
          data: JSON.stringify({ op: 0, t: "ready", d: {}, s: 1 }),
        }),
      0,
    );
  }

  #emit(type, event) {
    for (const listener of this.#listeners.get(type) ?? []) listener(event);
  }

  addEventListener(type, listener) {
    if (!this.#listeners.has(type)) this.#listeners.set(type, []);
    this.#listeners.get(type).push(listener);
  }

  send(data) {
    this.sent.push(JSON.parse(data));
  }

  close(code = 1000, reason = "") {
    if (this.readyState === 3) return;
    this.readyState = 3;
    setTimeout(() => this.#emit("close", { code, reason }), 0);
  }

  /** Simulates a network drop on an established connection. */
  drop() {
    this.readyState = 3;
    this.#emit("close", { code: 1006, reason: "network drop" });
  }
}

globalThis.WebSocket = FakeWebSocket;

/**
 * Builds the options a `Gateway` needs, collecting its state changes.
 *
 * @param {object} [extra] Overrides, e.g. a failing `session`.
 * @returns {{ states: string[], options: object }}
 */
function build(extra = {}) {
  const states = [];
  const options = {
    url: "ws://fake",
    intents: ["MESSAGES"],
    heartbeatMs: 30_000,
    commands: [],
    session: async () => ({
      session: "s",
      expiresAt: Date.now() + 3_600_000,
      gateway: {},
    }),
    onEvent: () => {},
    onState: (state, detail) =>
      states.push(detail ? `${state}: ${detail}` : state),
    log: () => {},
    ...extra,
  };
  return { states, options };
}

/** Counts how many connection attempts the gateway started. */
const attempts = (states) => states.filter((e) => e.startsWith("connecting")).length;


// 1. Session renewal fails: the loop must keep trying (it used to stop at one).
{
  FakeWebSocket.instances = [];
  mode = "mute";
  const { states, options } = build({
    session: async () => {
      throw new Error("fetch failed");
    },
  });
  const gateway = new Gateway(options);
  const outcome = gateway.connect().catch((error) => error.message);
  await sleep(3500);
  assert.ok(attempts(states) >= 3, `expected >=3 attempts, got ${attempts(states)}`);
  assert.ok(states.filter((e) => e.startsWith("reconnecting")).length >= 3);
  gateway.close();
  await outcome;
  console.log(`1. session failure: ${attempts(states)} attempts in 3.5s (was 1) OK`);
}

// 2. Socket refused: retries with backoff and no duplicated state.
{
  FakeWebSocket.instances = [];
  mode = "failure";
  const { states, options } = build();
  const gateway = new Gateway(options);
  gateway.connect().catch(() => {});
  await sleep(3500);
  assert.ok(attempts(states) >= 3, `expected >=3 attempts, got ${attempts(states)}`);
  assert.equal(
    states.filter((e) => e.startsWith("reconnecting (failed")).length,
    0,
    "no stray 'failed' state",
  );
  gateway.close();
  console.log(`2. refused socket: ${attempts(states)} attempts in 3.5s OK`);
}

// 3. Definitive refusal (4009): one attempt, then `refused`.
{
  FakeWebSocket.instances = [];
  mode = "refusal";
  const { states, options } = build();
  const gateway = new Gateway(options);
  const error = await gateway.connect().then(() => null, (e) => e);
  assert.ok(error, "connect() should reject");
  await sleep(1500);
  assert.equal(FakeWebSocket.instances.length, 1, "must not open another socket");
  assert.equal(gateway.state, "refused");
  assert.ok(states.some((e) => e.startsWith("refused")));
  console.log(`3. refusal 4009: 1 attempt, state ${gateway.state} OK`);
}

// 4. Drop after `ready`: opens a new connection and becomes ready again.
{
  FakeWebSocket.instances = [];
  mode = "ok";
  const { states, options } = build();
  const gateway = new Gateway(options);
  await gateway.connect();
  assert.equal(gateway.state, "ready");
  assert.equal(FakeWebSocket.instances.length, 1);

  FakeWebSocket.instances[0].drop();
  await sleep(1800);
  assert.equal(FakeWebSocket.instances.length, 2, "should open a second connection");
  assert.equal(gateway.state, "ready", "should be ready again");

  await Promise.all([gateway.connect(), gateway.connect()]);
  assert.equal(gateway.state, "ready");
  assert.equal(
    FakeWebSocket.instances.length,
    2,
    "connect() on a ready gateway must not open another socket",
  );

  gateway.close();
  const instances = FakeWebSocket.instances.length;
  await sleep(1200);
  assert.equal(FakeWebSocket.instances.length, instances, "close() must not reconnect");
  assert.equal(gateway.state, "closed");
  console.log(`4. drop after ready: reconnected and ready again (${states.length} state changes) OK`);
}

// 5. `close()` during the backoff wakes the wait and stops.
{
  FakeWebSocket.instances = [];
  mode = "failure";
  const { options } = build();
  const gateway = new Gateway(options);
  const cycle = gateway.connect().then(() => "ok", (error) => error.message);
  await sleep(1200);

  const start = Date.now();
  gateway.close();
  const outcome = await cycle;
  const settleMs = Date.now() - start;
  assert.ok(settleMs < 500, "connect() should settle quickly after close()");
  assert.equal(gateway.state, "closed");

  const instances = FakeWebSocket.instances.length;
  await sleep(1200);
  assert.equal(FakeWebSocket.instances.length, instances, "must not retry after close()");
  console.log(`5. close() in backoff: settled in ${settleMs}ms, no new attempt OK (${outcome})`);
}

// 6. `close()` during the handshake: settles and does not open another socket.
{
  FakeWebSocket.instances = [];
  mode = "mute";
  const { options } = build();
  const gateway = new Gateway(options);
  const cycle = gateway.connect().then(() => "ok", (error) => error.message);
  await sleep(300);
  assert.equal(FakeWebSocket.instances.length, 1);

  const start = Date.now();
  gateway.close();
  const outcome = await cycle;
  const settleMs = Date.now() - start;
  assert.ok(settleMs < 500, "connect() should settle quickly after close()");
  assert.equal(gateway.state, "closed");

  await sleep(1000);
  assert.equal(FakeWebSocket.instances.length, 1, "must not open a socket after close()");
  console.log(`6. close() during handshake: settled in ${settleMs}ms, state ${gateway.state} OK (${outcome})`);
}

console.log("\ngateway reconnection: all scenarios passed");
process.exit(0);
