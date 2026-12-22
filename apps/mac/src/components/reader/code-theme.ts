export function codeTheme() {
  return {
    name: "orka-dark",
    type: "dark" as const,
    colors: {
      "editor.foreground": "var(--text-primary)",
      "editor.background": "var(--surface-tertiary)",
      "terminal.ansiRed": "var(--fg-danger)",
      "terminal.ansiGreen": "var(--fg-success)",
    },
    tokenColors: [
      { scope: ["comment"], settings: { foreground: "var(--text-tertiary)" } },
      {
        scope: ["string", "markup.inline"],
        settings: { foreground: "var(--copper-11)" },
      },
      {
        scope: [
          "keyword",
          "storage",
          "constant",
          "entity.name.function",
          "support.function",
          "entity.name.tag",
          "markup.heading",
          "meta.mapping.key.yaml",
        ],
        settings: { foreground: "var(--fg-info)" },
      },
      {
        scope: [
          "punctuation",
          "punctuation.definition.heading.markdown",
          "punctuation.definition.list.begin.markdown",
        ],
        settings: { foreground: "var(--text-tertiary)" },
      },
      { scope: "markup.bold", settings: { fontStyle: "bold" } },
      { scope: "markup.italic", settings: { fontStyle: "italic" } },
      {
        scope: "markup.underline.link",
        settings: { foreground: "var(--fg-info)", fontStyle: "underline" },
      },
    ],
  };
}
