import { readFile } from "node:fs/promises";
export async function load(url, context, nextLoad) {
  if (url.endsWith(".md")) { const src = await readFile(new URL(url), "utf8"); return { format: "module", shortCircuit: true, source: "export default " + JSON.stringify(src) + ";" }; }
  return nextLoad(url, context);
}
