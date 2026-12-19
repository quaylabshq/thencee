(() => {
  const root = document.documentElement;
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const stored = () => {
    try {
      return localStorage.getItem("theme");
    } catch {
      return null;
    }
  };
  const apply = () => {
    const choice = stored();
    const theme =
      choice === "light" || choice === "dark"
        ? choice
        : dark.matches
          ? "dark"
          : "light";
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
  };
  apply();
  dark.addEventListener("change", apply);
  addEventListener("theme-change", apply);
  addEventListener("focus", apply);
  addEventListener("storage", (event) => {
    if (event.key === null || event.key === "theme") apply();
  });
})();
