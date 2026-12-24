const outer = document.getElementById("aura-ring-outer");
const inner = document.getElementById("aura-ring-inner");
const core = document.getElementById("aura-core");

window.updateEdgeAura = (y, progress) => {
  const center = Math.max(0, Math.min(1, Number(y))) * 700;
  const strength = Math.max(0, Math.min(1, Number(progress)));
  for (const ring of [outer, inner, core]) ring.setAttribute("cy", String(center));
  outer.setAttribute("r", String(65 + strength * 145));
  inner.setAttribute("r", String(34 + strength * 92));
  outer.style.opacity = String(strength * 0.78);
  inner.style.opacity = String(strength * 0.95);
  core.style.opacity = String(strength);
  outer.style.strokeWidth = String(2 + strength * 6);
  inner.style.strokeWidth = String(2 + strength * 4);
};

window.cancelEdgeAura = () => window.updateEdgeAura(0.5, 0);
window.dropEdgeAura = (y) => {
  const normalized = Math.max(0, Math.min(1, Number(y)));
  document.documentElement.style.setProperty("--drop-offset", `${(normalized - 0.5) * 100}vh`);
  window.updateEdgeAura(normalized, 1);
};

window.restartEdgeFlash = () => {
  document.body.classList.remove("active");
  void document.body.offsetWidth;
  document.body.classList.add("active");
};