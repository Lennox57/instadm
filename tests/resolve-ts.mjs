// node --test loader hook: the app imports its own modules without extension ("./ig"), as Next allows.
// Retry those relative imports with ".ts" so lib/bot.ts can be tested with plain node. "@/x" is the project root.
import { register } from "node:module";

register(
  "data:text/javascript," +
    encodeURIComponent(`
export async function resolve(specifier, context, next) {
  if (specifier.startsWith("@/")) specifier = new URL(specifier.slice(2) + ".ts", ${JSON.stringify(new URL("..", import.meta.url).href)}).href;
  try {
    return await next(specifier, context);
  } catch (e) {
    if (e?.code === "ERR_MODULE_NOT_FOUND" && specifier.startsWith(".") && !specifier.endsWith(".ts")) return next(specifier + ".ts", context);
    throw e;
  }
}`),
);
