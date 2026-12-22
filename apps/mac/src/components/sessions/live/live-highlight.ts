import { createHighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { codeTheme } from "../../reader/code-theme.js";

const theme = codeTheme();
const highlighter = createHighlighterCore({
  engine: createJavaScriptRegexEngine({ forgiving: true }),
  themes: [theme],
  langs: [],
});

const grammars = new Map([
  ["typescript", () => import("shiki/langs/typescript.mjs")],
  ["tsx", () => import("shiki/langs/tsx.mjs")],
  ["javascript", () => import("shiki/langs/javascript.mjs")],
  ["jsx", () => import("shiki/langs/jsx.mjs")],
  ["python", () => import("shiki/langs/python.mjs")],
  ["shellscript", () => import("shiki/langs/shellscript.mjs")],
  ["rust", () => import("shiki/langs/rust.mjs")],
  ["go", () => import("shiki/langs/go.mjs")],
  ["swift", () => import("shiki/langs/swift.mjs")],
  ["json", () => import("shiki/langs/json.mjs")],
  ["yaml", () => import("shiki/langs/yaml.mjs")],
  ["html", () => import("shiki/langs/html.mjs")],
  ["css", () => import("shiki/langs/css.mjs")],
  ["sql", () => import("shiki/langs/sql.mjs")],
  ["diff", () => import("shiki/langs/diff.mjs")],
  ["xml", () => import("shiki/langs/xml.mjs")],
]);

const aliases = new Map([
  ["ts", "typescript"],
  ["js", "javascript"],
  ["py", "python"],
  ["sh", "shellscript"],
  ["bash", "shellscript"],
  ["shell", "shellscript"],
  ["zsh", "shellscript"],
  ["rs", "rust"],
  ["yml", "yaml"],
  ["svg", "xml"],
]);

export async function highlight(source: string, language: string) {
  const lang = aliases.get(language) ?? language;
  const load = grammars.get(lang);
  if (!load) return;
  const engine = await highlighter;
  if (!engine.getLoadedLanguages().includes(lang))
    await engine.loadLanguage(load());
  return engine.codeToTokens(source, {
    lang,
    theme: theme.name,
    tokenizeMaxLineLength: 1024,
  }).tokens;
}
