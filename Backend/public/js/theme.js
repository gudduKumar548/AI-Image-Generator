// Runs before the page is drawn, so the saved theme never flashes.
try {
  const saved = localStorage.getItem("theme");
  if (saved === "dark" || saved === "light") document.documentElement.dataset.theme = saved;
} catch {
  // Storage is blocked: the system setting decides.
}
