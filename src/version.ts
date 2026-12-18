// kura's version, from package.json (one folder up from src/ and dist/).

import fs from "node:fs";

export const VERSION: string = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
