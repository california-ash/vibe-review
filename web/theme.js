// Runs before first paint so the chosen theme never flashes.
(function () {
  var t = "system";
  try { t = localStorage.getItem("vr-theme") || "system"; } catch (e) {}
  if (t === "light" || t === "dark") document.documentElement.setAttribute("data-theme", t);
})();
