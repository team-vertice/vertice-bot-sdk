// O Node não lê `.env` sozinho: com o token só no arquivo, `npm run eco`
// falharia dizendo que a variável não existe. Este módulo carrega o `.env` do
// diretório onde o comando roda (o normal é a raiz do pacote) com o leitor
// nativo do Node 22+ — o SDK continua sem `dotenv` nem qualquer dependência.
//
// Variável já definida no ambiente ganha do arquivo: `VERTICE_URL=… npm run
// eco` continua valendo mais do que o `.env`.
import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
const ARQUIVO = ".env";
if (existsSync(ARQUIVO)) {
    try {
        loadEnvFile(ARQUIVO);
    }
    catch (erro) {
        // Arquivo ilegível ou linha malformada: seguimos com o ambiente e o
        // exemplo avisa se faltar o token.
        console.warn(`.env ignorado: ${erro instanceof Error ? erro.message : erro}`);
    }
}
//# sourceMappingURL=ambiente.js.map