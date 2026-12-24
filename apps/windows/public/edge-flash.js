const outer = document.getElementById("aura-ring-outer");
const inner = document.getElementById("aura-ring-inner");
const core = document.getElementById("aura-core");

function normalizedSide(value) {
  return value === "left" ? "left" : "right";
}

window.updateEdgeAura = (y, progress, side = "right") => {
  const normalized = Math.max(0, Math.min(1, Number(y)));
  const strength = Math.max(0, Math.min(1, Number(progress)));
  const edge = normalizedSide(side);
  const centerX = edge === "left" ? 0 : 1000;
  const centerY = 180 + normalized * 340;
  for (const ring of [outer, inner, core]) {
    ring.setAttribute("cx", String(centerX));
    ring.setAttribute("cy", String(centerY));
  }
  outer.setAttribute("r", String(65 + strength * 145));
  inner.setAttribute("r", String(34 + strength * 92));
  outer.style.opacity = String(strength * 0.78);
  inner.style.opacity = String(strength * 0.95);
  core.style.opacity = String(strength);
  outer.style.strokeWidth = String(2 + strength * 6);
  inner.style.strokeWidth = String(2 + strength * 4);
};

window.cancelEdgeAura = () => window.updateEdgeAura(0.5, 0, "right");

window.dropEdgeAura = (y, side = "right") => {
  const normalized = Math.max(0, Math.min(1, Number(y)));
  const edge = normalizedSide(side);
  const offset = Math.max(-18, Math.min(18, (normalized - 0.5) * 36));
  document.documentElement.style.setProperty("--drop-offset", `${offset}vh`);
  document.documentElement.style.setProperty("--center-offset", `${-offset * 0.55}vh`);
  document.documentElement.style.setProperty("--start-x", edge === "left" ? "0px" : "calc(100vw - 70px)");
  document.documentElement.style.setProperty("--start-step", edge === "left" ? "10vw" : "-10vw");
  document.body.classList.remove("from-left", "from-right");
  document.body.classList.add(edge === "left" ? "from-left" : "from-right");
  window.updateEdgeAura(normalized, 1, edge);
};

window.restartEdgeFlash = () => {
  document.body.classList.remove("active");
  void document.body.offsetWidth;
  document.body.classList.add("active");
};