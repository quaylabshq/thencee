export type Provider = "codex" | "claude";
export const providerNames = { codex: "Codex", claude: "Claude Code" };
export const operations = {
  investigate: "Investigation",
  implement: "Implementation",
  test: "Testing",
  review: "Review",
  correct: "Corrections",
};
export type Operation = keyof typeof operations;
