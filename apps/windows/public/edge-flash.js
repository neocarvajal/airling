const outer = document.getElementById("aura-ring-outer");
const inner = document.getElementById("aura-ring-inner");
const core = document.getElementById("aura-core");
const motionPath = document.getElementById("file-motion-path");
const fileMotion = document.getElementById("file-motion");
const fileOpacity = document.getElementById("file-opacity");
const fileScale = document.getElementById("file-scale");

function normalizedSide(value) {
  return value === "left" ? "left" : "right";
}

window.updateEdgeAura = (y, progress, side = "right") => {
  const normalized = Math.max(0, Math.min(1, Number(y)));
  const strength = Math.max(0, Math.min(1, Number(progress)));
  const active = strength > 0.02;
  document.body.classList.toggle("aura-active", active);
  const visibleStrength = active ? Math.max(0.24, strength) : 0;
  const edge = normalizedSide(side);
  const centerX = edge === "left" ? 0 : 1000;
  const centerY = 180 + normalized * 340;
  for (const ring of [outer, inner, core]) {
    ring.setAttribute("cx", String(centerX));
    ring.setAttribute("cy", String(centerY));
  }
  outer.setAttribute("r", String(65 + strength * 145));
  inner.setAttribute("r", String(34 + strength * 92));
  outer.style.opacity = String(visibleStrength * 0.82);
  inner.style.opacity = String(visibleStrength * 0.96);
  core.style.opacity = String(visibleStrength);
  outer.style.strokeWidth = String(2 + strength * 6);
  inner.style.strokeWidth = String(2 + strength * 4);
};

window.cancelEdgeAura = () => window.updateEdgeAura(0.5, 0, "right");

window.dropEdgeAura = (y, side = "right") => {
  const normalized = Math.max(0, Math.min(1, Number(y)));
  const edge = normalizedSide(side);
  const offset = Math.max(-18, Math.min(18, (normalized - 0.5) * 36));
  motionPath.setAttribute("href", edge === "left" ? "#route-from-left" : "#route-from-right");
  motionPath.setAttributeNS("http://www.w3.org/1999/xlink", "xlink:href", edge === "left" ? "#route-from-left" : "#route-from-right");
  document.documentElement.style.setProperty("--drop-offset", `${offset}vh`);
  document.body.classList.remove("from-left", "from-right");
  document.body.classList.add(edge === "left" ? "from-left" : "from-right");
  window.updateEdgeAura(normalized, 1, edge);
};

window.restartEdgeFlash = () => {
  document.body.classList.remove("active");
  void document.body.offsetWidth;
  document.body.classList.add("active");
  for (const animation of [fileMotion, fileOpacity, fileScale]) {
    if (!animation) continue;
    try { animation.endElement(); } catch (_) { /* No previous run to end. */ }
    animation.beginElement();
  }
};
