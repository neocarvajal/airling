const outer = document.getElementById("aura-ring-outer");
const inner = document.getElementById("aura-ring-inner");
const core = document.getElementById("aura-core");
const edgeGlassLeft = document.getElementById("edge-glass-left");
const edgeGlassRight = document.getElementById("edge-glass-right");
const motionPath = document.getElementById("file-motion-path");
const leftRoute = document.getElementById("route-from-left");
const rightRoute = document.getElementById("route-from-right");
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
  const glass = edge === "left" ? edgeGlassLeft : edgeGlassRight;
  const inactiveGlass = edge === "left" ? edgeGlassRight : edgeGlassLeft;
  glass.style.opacity = String(active ? 0.48 + strength * 0.48 : 0);
  glass.style.transform = `translateY(${centerY - 350}px) scale(${0.92 + strength * 0.1})`;
  inactiveGlass.style.opacity = "0";
  for (const ring of [outer, inner, core]) {
    ring.setAttribute("cx", String(centerX));
    ring.setAttribute("cy", String(centerY));
  }
  outer.setAttribute("r", String(24 + strength * 32));
  inner.setAttribute("r", String(13 + strength * 18));
  outer.style.opacity = String(visibleStrength * 0.62);
  inner.style.opacity = String(visibleStrength * 0.78);
  core.style.opacity = String(visibleStrength * 0.86);
  outer.style.strokeWidth = String(1.3 + strength * 1.2);
  inner.style.strokeWidth = String(1.2 + strength * 0.9);
};

window.cancelEdgeAura = () => window.updateEdgeAura(0.5, 0, "right");

window.dropEdgeAura = (y, side = "right") => {
  const normalized = Math.max(0, Math.min(1, Number(y)));
  const edge = normalizedSide(side);
  const startY = 180 + normalized * 340;
  // Keep the dotted guide and the file's actual motion on the same SVG path,
  // starting at the vertical position where the phone released the file.
  leftRoute.setAttribute("d",
    `M 20 ${startY} C 240 ${startY - 90} 420 ${startY - 60} 535 ${startY + 15} S 790 ${Math.min(680, startY + 160)} 850 620`);
  rightRoute.setAttribute("d",
    `M 980 ${startY} C 890 ${startY} 880 ${startY + 75} 900 ${startY + 150} S 940 ${Math.min(680, startY + 220)} 850 620`);
  motionPath.setAttribute("href", edge === "left" ? "#route-from-left" : "#route-from-right");
  motionPath.setAttributeNS("http://www.w3.org/1999/xlink", "xlink:href", edge === "left" ? "#route-from-left" : "#route-from-right");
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
