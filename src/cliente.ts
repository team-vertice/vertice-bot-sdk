// O bot, do ponto de vista de quem escreve um: `start`, `on`, `command`,
// `enviar`. O resto (token, sessão, batimento, reconexão) fica por baixo.
import { ErroDaApi, Http } from "./http.js";
import { Gateway, type EstadoDoGateway } from "./gateway.js";
import type {
  CanalDeTexto,
  ComandoAnunciado,
  Descoberta,
  ServidorIce,
  Eventos,
  Intencao,
  Mensagem,
  Sessao,
} from "./tipos.js";

/** Renova a sessão um pouco antes de vencer, para não cair no meio do evento. */
const RENOVAR_ANTES_MS = 120_000;

export interface OpcoesDoBot {
  /** `vtb_…` copiado do painel (aba Bots). */
  token: string;
  /** Base do servidor. Padrão: `http://localhost:8080`. */
  baseUrl?: string;
  /** Intents que este processo quer; o servidor recusa o que o painel não deu. */
  intents?: Intencao[];
  /** Diagnóstico: uma linha por mudança de estado. */
  log?: (mensagem: string) => void;
}

export interface ContextoDoComando {
  mensagem: Mensagem;
  canal: CanalDeTexto;
  /** `!tocar a.mp3` → `["a.mp3"]` (já separado por espaço). */
  args: string[];
  /** Tudo o que vinha depois do comando. */
  resto: string;
  /** Responde no mesmo canal. */
  responder(texto: string): Promise<Mensagem>;
  /** Apaga a mensagem que disparou o comando (só se for do bot). */
  apagar(): Promise<void>;
}

interface Comando {
  nome: string;
  descricao?: string;
  /** Canais em que ele vale; vazio = todos os que o bot pode falar. */
  canais: string[];
  executar: (contexto: ContextoDoComando) => void | Promise<void>;
}

type Ouvinte<K extends keyof Eventos> = (dados: Eventos[K]) => void | Promise<void>;

export class Bot {
  readonly #http: Http;
  readonly #intents: Intencao[];
  readonly #log: (mensagem: string) => void;
  readonly #ouvintes = new Map<string, Set<(dados: never) => void>>();
  readonly #comandos: Comando[] = [];
  readonly #ouvintesDeEstado = new Set<(estado: EstadoDoGateway) => void>();
  #descoberta: Descoberta | null = null;
  #sessao: Sessao | null = null;
  #gateway: Gateway | null = null;
  #ultimoErro: Error | null = null;

  constructor(opcoes: OpcoesDoBot) {
    this.#http = new Http({ baseUrl: opcoes.baseUrl, token: opcoes.token });
    this.#intents = opcoes.intents ?? ["MESSAGES"];
    this.#log = opcoes.log ?? (() => {});
  }

  get bot(): Descoberta["bot"] | null {
    return this.#descoberta?.bot ?? null;
  }

  get canais(): Descoberta["canais"] | null {
    return this.#descoberta?.canais ?? null;
  }

  /** ICE que o servidor entregou na descoberta (a voz do bot usa o mesmo). */
  get iceServers(): ServidorIce[] {
    return this.#descoberta?.iceServers ?? [];
  }

  get estado(): EstadoDoGateway | "parado" {
    return this.#gateway?.estado ?? "parado";
  }

  /**
   * Avisa a cada mudança do gateway. A voz usa isso para soltar a sala quando a
   * conexão cai: o `resume` devolve os eventos, mas não a vaga na voz.
   */
  aoMudarEstado(ouvinte: (estado: EstadoDoGateway) => void): this {
    this.#ouvintesDeEstado.add(ouvinte);
    return this;
  }

  /** Último erro de conexão, para quem quiser mostrar num `/status`. */
  get ultimoErro(): Error | null {
    return this.#ultimoErro;
  }

  /** Descobre o que o bot pode, abre sessão e conecta o gateway. */
  async start(): Promise<this> {
    this.#descoberta = await this.#http.descobrir();
    this.#log(
      `conectando como @${this.#descoberta.bot.usuario} (${this.#descoberta.canais.texto.length} canal(is) de texto)`,
    );
    this.#sessao = await this.#http.abrirSessao();
    this.#gateway = new Gateway({
      url: this.#descoberta.gateway.url,
      heartbeatMs: this.#descoberta.gateway.heartbeatMs,
      intents: this.#intents,
      comandos: this.#anunciarComandos(),
      sessao: () => this.#sessaoValida(),
      aoEvento: (t, d) => this.#despachar(t, d),
      aoEstado: (estado, detalhe) => {
        if (estado === "recusado") this.#ultimoErro = new Error(detalhe ?? estado);
        this.#log(`gateway: ${estado}${detalhe ? ` (${detalhe})` : ""}`);
        for (const ouvinte of this.#ouvintesDeEstado) {
          try {
            ouvinte(estado);
          } catch (erro) {
            this.#log(`ouvinte de estado falhou: ${erro}`);
          }
        }
      },
      log: this.#log,
    });
    await this.#gateway.conectar();
    return this;
  }

  /**
   * No reconectar, pede sessão nova quando a atual está perto de vencer. Girar
   * o token ou desativar o bot derruba a conexão de vez (4009) — aí `start`
   * falha de propósito, em vez de ficar tentando com uma credencial morta.
   */
  async #sessaoValida(): Promise<Sessao> {
    const atual = this.#sessao;
    if (atual && atual.expiraEm - RENOVAR_ANTES_MS > Date.now()) return atual;
    this.#sessao = await this.#http.abrirSessao();
    return this.#sessao;
  }

  /** Ação crua no gateway (a voz usa: entrar/sair/sinalizar). */
  agir(tipo: string, dados: Record<string, unknown> = {}): void {
    if (!this.#gateway) throw new Error("Chame `start()` antes de agir no gateway.");
    this.#gateway.agir(tipo, dados);
  }

  async stop(): Promise<void> {
    this.#gateway?.fechar();
    this.#gateway = null;
    this.#sessao = null;
  }

  /** Escuta um evento do gateway (`message.created`, `voice.joined`…). */
  on<K extends keyof Eventos>(nome: K, ouvinte: Ouvinte<K>): this {
    if (!this.#ouvintes.has(nome)) this.#ouvintes.set(nome, new Set());
    this.#ouvintes.get(nome)!.add(ouvinte as (dados: never) => void);
    return this;
  }

  off<K extends keyof Eventos>(nome: K, ouvinte: Ouvinte<K>): this {
    this.#ouvintes.get(nome)?.delete(ouvinte as (dados: never) => void);
    return this;
  }

  #despachar<K extends keyof Eventos>(nome: K, dados: Eventos[K]): void {
    if (nome === "message.created") this.#talvezComando(dados as Eventos["message.created"]);
    for (const ouvinte of this.#ouvintes.get(nome) ?? []) {
      try {
        const resultado = (ouvinte as (d: Eventos[K]) => unknown)(dados);
        if (resultado instanceof Promise) resultado.catch((erro) => this.#log(`ouvinte falhou: ${erro}`));
      } catch (erro) {
        this.#log(`ouvinte falhou: ${erro}`);
      }
    }
  }

  // ---- comandos (o `!tocar` de todo dia)

  /**
   * Registra um comando. O prefixo do canal (`!`) é do servidor: aqui o nome é
   * só `tocar`. Sem `canais`, vale em todos os canais em que o bot pode falar.
   */
  command(
    nome: string,
    opcoesOuFn:
      | { descricao?: string; canais?: string[] }
      | ((contexto: ContextoDoComando) => void | Promise<void>),
    talvezFn?: (contexto: ContextoDoComando) => void | Promise<void>,
  ): this {
    const opcoes = typeof opcoesOuFn === "function" ? {} : opcoesOuFn;
    const executar = typeof opcoesOuFn === "function" ? opcoesOuFn : talvezFn;
    if (!executar) throw new Error(`O comando ${nome} não tem o que executar.`);
    this.#comandos.push({
      nome: nome.replace(/^[!\/]/, "").toLowerCase(),
      ...(opcoes.descricao ? { descricao: opcoes.descricao } : {}),
      canais: (opcoes.canais ?? []).map((c) => c.toUpperCase()),
      executar,
    });
    // Anunciar aqui e não só no `start()`: registrar comando depois de
    // conectar também precisa aparecer no autocompletar.
    this.#anunciarComandos();
    return this;
  }

  /** O que vai no `identify`: nome e descrição, sem as funções. */
  #anunciarComandos(): ComandoAnunciado[] {
    const anunciados = this.#comandos.map(({ nome, descricao }) =>
      descricao ? { nome, descricao } : { nome },
    );
    // Já conectado: manda a lista nova sem reconectar (o autocompletar do
    // cliente se atualiza na hora).
    if (this.#gateway?.estado === "pronto")
      this.#gateway.agir("comandos", { comandos: anunciados });
    return anunciados;
  }

  /** Nomes registrados (útil num comando `!ajuda`). */
  get comandos(): { nome: string; descricao?: string }[] {
    return this.#comandos.map(({ nome, descricao }) =>
      descricao ? { nome, descricao } : { nome },
    );
  }

  #talvezComando(mensagem: Eventos["message.created"]): void {
    if (!mensagem.texto || !mensagem.sala) return;
    // O bot não executa os próprios comandos: senão `!eco !eco …` vira laço.
    if (mensagem.autorBot && mensagem.autorId === this.#descoberta?.bot.id) return;
    const canal = this.#descoberta?.canais.texto.find((c) => c.code === mensagem.sala);
    if (!canal) return;
    const texto = mensagem.texto.trim();
    const prefixo = canal.prefixo;
    // Sem prefixo no canal, o comando é o primeiro token ("tocar x").
    const semPrefixo = prefixo && texto.startsWith(prefixo) ? texto.slice(prefixo.length) : texto;
    if (prefixo && !texto.startsWith(prefixo)) return;
    const [bruto = "", ...args] = semPrefixo.split(/\s+/);
    const nome = bruto.toLowerCase();
    const comando = this.#comandos.find(
      (c) => c.nome === nome && (c.canais.length === 0 || c.canais.includes(canal.code)),
    );
    if (!comando) return;
    const contexto: ContextoDoComando = {
      mensagem,
      canal,
      args,
      resto: semPrefixo.slice(bruto.length).trim(),
      responder: (resposta) => this.enviar(canal.code, resposta),
      apagar: () => this.#http.apagar(canal.code, mensagem.id, this.#sessao?.sessao),
    };
    Promise.resolve(comando.executar(contexto)).catch((erro: Error) =>
      this.#log(`comando ${comando.nome} falhou: ${erro.message}`),
    );
  }

  // ---- mensagens

  /**
   * Manda uma mensagem. Vai pelo HTTP de propósito: a resposta traz o item
   * criado (id, horário), e o gateway já entrega o `message.created` a todos.
   */
  enviar(canal: string, texto: string): Promise<Mensagem> {
    return this.#http.enviar(canal.toUpperCase(), texto, this.#sessao?.sessao);
  }

  /**
   * Manda áudio como **mensagem de voz** (o item que o cliente mostra como
   * "mensagem de voz" e toca no chat).
   */
  enviarVoz(
    canal: string,
    audio: Uint8Array,
    opcoes: { nome?: string; mime?: string } = {},
  ): Promise<Mensagem> {
    return this.#http.enviarArquivo(canal.toUpperCase(), audio, {
      nome: opcoes.nome ?? "recado.wav",
      mime: opcoes.mime ?? "audio/wav",
      tipo: "voz",
      sessao: this.#sessao?.sessao,
    });
  }

  /** Qualquer outro arquivo (imagem, PDF, áudio como anexo comum). */
  enviarArquivo(
    canal: string,
    conteudo: Uint8Array,
    opcoes: { nome?: string; mime?: string } = {},
  ): Promise<Mensagem> {
    return this.#http.enviarArquivo(canal.toUpperCase(), conteudo, {
      nome: opcoes.nome ?? "arquivo",
      mime: opcoes.mime ?? "application/octet-stream",
      tipo: "arquivo",
      sessao: this.#sessao?.sessao,
    });
  }

  /** Página do histórico (100 itens; `antesDe` para trás). */
  historico(canal: string, antesDe?: number) {
    return this.#http.historico(canal.toUpperCase(), {
      ...(antesDe ? { antesDe } : {}),
      sessao: this.#sessao?.sessao,
    });
  }

  apagar(canal: string, id: string): Promise<void> {
    return this.#http.apagar(canal.toUpperCase(), id, this.#sessao?.sessao);
  }

  /** Reabre só a descoberta (depois de mudar canais no painel). */
  async recarregar(): Promise<Descoberta> {
    this.#descoberta = await this.#http.descobrir();
    return this.#descoberta;
  }
}

export { ErroDaApi };
