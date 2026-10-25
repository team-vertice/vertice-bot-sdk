// HTTP dos bots: descoberta, sessão e as rotas de mensagem. Sem dependência:
// `fetch` é global no Node 22+.
import type { Descoberta, Intencao, Mensagem, Sessao } from "./tipos.js";

export class ErroDaApi extends Error {
  constructor(
    mensagem: string,
    readonly status: number,
    readonly codigo: string | null = null,
  ) {
    super(mensagem);
    this.name = "ErroDaApi";
  }
}

export interface OpcoesHttp {
  /** Base do servidor, ex.: `https://vertice.exemplo` (padrão: `http://localhost:8080`). */
  baseUrl?: string;
  /** Token do bot (`vtb_…`), copiado do painel. */
  token: string;
  /** Injetável em teste; o padrão é o `fetch` global. */
  fetch?: typeof fetch;
}

const SEM_BARRA = /\/+$/;

export class Http {
  readonly #base: string;
  readonly #token: string;
  readonly #fetch: typeof fetch;

  constructor({ baseUrl = "http://localhost:8080", token, fetch: buscar }: OpcoesHttp) {
    if (!token) throw new Error("Falta o token do bot (o `vtb_…` do painel).");
    this.#base = baseUrl.replace(SEM_BARRA, "");
    this.#token = token;
    this.#fetch = buscar ?? globalThis.fetch;
  }

  async #pedir<T>(
    caminho: string,
    {
      metodo = "GET",
      sessao,
      corpo,
    }: { metodo?: string; sessao?: string; corpo?: unknown } = {},
  ): Promise<T> {
    const cabecalhos: Record<string, string> = {
      Accept: "application/json",
      // O token vale sempre; a sessão só quando já se tem uma em mãos.
      Authorization: sessao ? `Bearer ${sessao}` : `Bot ${this.#token}`,
    };
    let envio: string | undefined;
    if (corpo !== undefined) {
      cabecalhos["Content-Type"] = "application/json";
      envio = JSON.stringify(corpo);
    }
    const resposta = await this.#fetch(this.#base + caminho, {
      method: metodo,
      headers: cabecalhos,
      body: envio,
    });
    const texto = await resposta.text();
    let dados: unknown = null;
    try {
      dados = texto ? JSON.parse(texto) : null;
    } catch {
      dados = null;
    }
    if (!resposta.ok) {
      const erro = (dados ?? {}) as { erro?: string; codigo?: string };
      throw new ErroDaApi(
        erro.erro ?? `O servidor respondeu ${resposta.status}.`,
        resposta.status,
        erro.codigo ?? null,
      );
    }
    return dados as T;
  }

  /** Tudo o que este bot pode fazer, do jeito que o servidor configurou. */
  descobrir(): Promise<Descoberta> {
    return this.#pedir<Descoberta>("/api/bots/gateway");
  }

  /** Token → sessão curta (15 min). O SDK renova sozinho antes de vencer. */
  abrirSessao(): Promise<Sessao> {
    return this.#pedir<Sessao>("/api/bots/session", { metodo: "POST" });
  }

  /** Manda uma mensagem pelo HTTP (o gateway faz o mesmo por WebSocket). */
  async enviar(code: string, texto: string, sessao?: string): Promise<Mensagem> {
    const resposta = await this.#pedir<{ mensagem: Mensagem }>(
      `/api/bots/channels/${encodeURIComponent(code)}/messages`,
      { metodo: "POST", sessao, corpo: { content: texto } },
    );
    return resposta.mensagem;
  }

  historico(
    code: string,
    { antesDe, sessao }: { antesDe?: number; sessao?: string } = {},
  ): Promise<{ sala: string; mensagens: Mensagem[]; temMais: boolean }> {
    const consulta = antesDe ? `?antesDe=${antesDe}` : "";
    return this.#pedir(
      `/api/bots/channels/${encodeURIComponent(code)}/messages${consulta}`,
      { sessao },
    );
  }

  /**
   * Arquivo (ou áudio de voz) num canal: o corpo vai cru, com o tipo no
   * cabeçalho — o mesmo caminho do upload do chat, sem multipart.
   */
  async enviarArquivo(
    code: string,
    corpo: Uint8Array,
    {
      nome = "arquivo",
      mime = "application/octet-stream",
      tipo = "arquivo",
      sessao,
    }: { nome?: string; mime?: string; tipo?: "arquivo" | "voz"; sessao?: string } = {},
  ): Promise<Mensagem> {
    const resposta = await this.#fetch(
      `${this.#base}/api/bots/channels/${encodeURIComponent(code)}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: sessao ? `Bearer ${sessao}` : `Bot ${this.#token}`,
          "Content-Type": mime,
          // O servidor desfaz o percentual: nome com acento passa inteiro.
          "X-Vertice-Nome": encodeURIComponent(nome),
          "X-Vertice-Tipo": tipo,
        },
        body: corpo as unknown as BodyInit,
      },
    );
    const texto = await resposta.text();
    const dados = (() => {
      try {
        return JSON.parse(texto) as { mensagem?: Mensagem; erro?: string; codigo?: string };
      } catch {
        return {} as { mensagem?: Mensagem; erro?: string; codigo?: string };
      }
    })();
    if (!resposta.ok || !dados.mensagem)
      throw new ErroDaApi(
        dados.erro ?? `O servidor respondeu ${resposta.status}.`,
        resposta.status,
        dados.codigo ?? null,
      );
    return dados.mensagem;
  }

  /** Só o que o próprio bot escreveu (o servidor recusa o resto). */
  async apagar(code: string, id: string, sessao?: string): Promise<void> {
    await this.#pedir<null>(
      `/api/bots/messages/${encodeURIComponent(id)}?canal=${encodeURIComponent(code)}`,
      { metodo: "DELETE", sessao },
    );
  }

  /** Intents que o servidor liberou, para quem quer conferir antes de conectar. */
  async intents(): Promise<Intencao[]> {
    return (await this.descobrir()).intents;
  }
}
