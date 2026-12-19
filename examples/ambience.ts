// Node does not read `.env` on its own: with the token only in the file,
// `npm run echo` would fail saying the variable does not exist. This module loads
// the `.env` from the directory the command runs in (normally the package root)
// using Node 22+'s native reader — the SDK still needs no `dotenv` or any other
// dependency.
//
// A variable already set in the environment wins over the file: `VERTICE_URL=…
// npm run echo` still takes precedence over `.env`.
import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";

/** File looked up in the current working directory. */
const ENV_FILE = ".env";

if (existsSync(ENV_FILE)) {
  try {
    loadEnvFile(ENV_FILE);
  } catch (error) {
    // Unreadable file or malformed line: carry on with the environment and let
    // the example complain if the token is missing.
    console.warn(`.env ignored: ${error instanceof Error ? error.message : error}`);
  }
}
