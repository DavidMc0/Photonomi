// Apply a saved light/dark choice before the page paints, so it doesn't flash.
// A file rather than an inline script, so pages work under a strict content policy (Antnet).
try {
  var t = localStorage.getItem("photonomi.theme");
  if (t === "light" || t === "dark") document.documentElement.dataset.theme = t;
} catch (e) {}
