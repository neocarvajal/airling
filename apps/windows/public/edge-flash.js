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
const shaderCanvas = document.getElementById("edge-shader");
const reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// Lightweight native WebGL chromatic-ring portal shader (no Three.js needed).
let shaderRaf = 0;
let shaderGl = null;
let shaderTimeLoc = null;
let shaderResLoc = null;
let shaderTime = 1.0;

function initEdgeShader() {
  if (!shaderCanvas || reducedMotion || shaderGl) return;
  const gl = shaderCanvas.getContext("webgl", { antialias: true, alpha: true });
  if (!gl) return;
  const vsSource = `attribute vec2 position; void main() { gl_Position = vec4(position, 0.0, 1.0); }`;
  const fsSource = `
    precision highp float;
    uniform vec2 resolution;
    uniform float time;
    void main(void) {
      vec2 uv = (gl_FragCoord.xy * 2.0 - resolution.xy) / min(resolution.x, resolution.y);
      float t = time * 0.05;
      float lineWidth = 0.002;
      vec3 color = vec3(0.0);
      for (int j = 0; j < 3; j++) {
        for (int i = 0; i < 5; i++) {
          color[j] += lineWidth * float(i * i) / max(0.001, abs(fract(t - 0.01 * float(j) + float(i) * 0.01) * 5.0 - length(uv) + mod(uv.x + uv.y, 0.2)));
        }
      }
      gl_FragColor = vec4(color, 1.0);
    }
  `;
  const compile = (type, src) => {
    const s = gl.createShader(type);
    if (!s) return null;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
  };
  const vs = compile(gl.VERTEX_SHADER, vsSource);
  const fs = compile(gl.FRAGMENT_SHADER, fsSource);
  const program = gl.createProgram();
  if (!vs || !fs || !program) return;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
  gl.useProgram(program);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const pos = gl.getAttribLocation(program, "position");
  gl.enableVertexAttribArray(pos);
  gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
  shaderGl = gl;
  shaderTimeLoc = gl.getUniformLocation(program, "time");
  shaderResLoc = gl.getUniformLocation(program, "resolution");
  resizeEdgeShader();
}

function resizeEdgeShader() {
  if (!shaderCanvas || !shaderGl) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.floor(window.innerWidth * dpr));
  const h = Math.max(1, Math.floor(window.innerHeight * dpr));
  if (shaderCanvas.width !== w || shaderCanvas.height !== h) {
    shaderCanvas.width = w;
    shaderCanvas.height = h;
  }
  shaderGl.viewport(0, 0, w, h);
  if (shaderResLoc) shaderGl.uniform2f(shaderResLoc, w, h);
}

function updateShaderMask(edge, normalizedY, strength) {
  if (!shaderCanvas) return;
  const x = edge === "left" ? "0%" : "100%";
  const yPct = Math.round(((180 + normalizedY * 340) / 700) * 100);
  const radius = Math.round(180 + strength * 190);
  const mask = `radial-gradient(circle ${radius}px at ${x} ${yPct}%, rgba(0,0,0,0.96) 0%, rgba(0,0,0,0.44) 48%, transparent 100%)`;
  shaderCanvas.style.maskImage = mask;
  shaderCanvas.style.webkitMaskImage = mask;
}

function startShaderLoop() {
  initEdgeShader();
  if (!shaderGl || shaderRaf) return;
  const tick = () => {
    shaderRaf = requestAnimationFrame(tick);
    shaderTime += 0.05;
    if (shaderTimeLoc) shaderGl.uniform1f(shaderTimeLoc, shaderTime);
    shaderGl.drawArrays(shaderGl.TRIANGLE_STRIP, 0, 4);
  };
  tick();
}

function stopShaderLoop() {
  if (shaderRaf) {
    cancelAnimationFrame(shaderRaf);
    shaderRaf = 0;
  }
}

window.addEventListener("resize", resizeEdgeShader, false);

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
  updateShaderMask(edge, normalized, strength);
  if (active) {
    startShaderLoop();
  } else if (!document.body.classList.contains("active")) {
    stopShaderLoop();
  }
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
  startShaderLoop();
  window.setTimeout(() => {
    if (!document.body.classList.contains("aura-active")) stopShaderLoop();
  }, 2100);
  for (const animation of [fileMotion, fileOpacity, fileScale]) {
    if (!animation) continue;
    try { animation.endElement(); } catch (_) { /* No previous run to end. */ }
    animation.beginElement();
  }
};
