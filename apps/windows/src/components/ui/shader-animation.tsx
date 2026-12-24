"use client"

import { useEffect, useRef } from "react"

export interface ShaderAnimationProps {
  className?: string
  /** Optional opacity multiplier (0 to 1) for subtle overlays. */
  opacity?: number
  /** Optional speed multiplier relative to the default shader pace. */
  speed?: number
  /** Optional CSS mask-image for radial/edge blending. */
  maskImage?: string
}

const VERTEX_SHADER = `
  attribute vec2 position;
  void main() {
    gl_Position = vec4(position, 0.0, 1.0);
  }
`

const FRAGMENT_SHADER = `
  #define TWO_PI 6.2831853072
  #define PI 3.14159265359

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

    gl_FragColor = vec4(color[0], color[1], color[2], 1.0);
  }
`

function compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader)
    return null
  }
  return shader
}

export function ShaderAnimation({
  className,
  opacity = 1,
  speed = 1,
  maskImage,
}: ShaderAnimationProps) {
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const canvas = document.createElement("canvas")
    canvas.style.width = "100%"
    canvas.style.height = "100%"
    canvas.style.display = "block"
    container.appendChild(canvas)

    const gl = canvas.getContext("webgl", { antialias: true, alpha: true })
    if (!gl) {
      return () => {
        if (canvas.parentElement === container) {
          container.removeChild(canvas)
        }
      }
    }

    const vertexShader = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER)
    const fragmentShader = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER)
    const program = gl.createProgram()

    if (!vertexShader || !fragmentShader || !program) {
      if (vertexShader) gl.deleteShader(vertexShader)
      if (fragmentShader) gl.deleteShader(fragmentShader)
      if (program) gl.deleteProgram(program)
      if (canvas.parentElement === container) container.removeChild(canvas)
      return
    }

    gl.attachShader(program, vertexShader)
    gl.attachShader(program, fragmentShader)
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program)
      gl.deleteShader(vertexShader)
      gl.deleteShader(fragmentShader)
      if (canvas.parentElement === container) container.removeChild(canvas)
      return
    }

    const vertices = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1])
    const buffer = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW)

    const positionLoc = gl.getAttribLocation(program, "position")
    gl.enableVertexAttribArray(positionLoc)
    gl.vertexAttribPointer(positionLoc, 2, gl.FLOAT, false, 0, 0)

    const timeLoc = gl.getUniformLocation(program, "time")
    const resolutionLoc = gl.getUniformLocation(program, "resolution")

    gl.useProgram(program)

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const width = Math.max(1, Math.floor(container.clientWidth * dpr))
      const height = Math.max(1, Math.floor(container.clientHeight * dpr))
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width
        canvas.height = height
      }
      gl.viewport(0, 0, width, height)
      if (resolutionLoc) {
        gl.uniform2f(resolutionLoc, width, height)
      }
    }

    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false
    let time = 1.0
    let animationId = 0

    const renderFrame = () => {
      if (timeLoc) gl.uniform1f(timeLoc, time)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    }

    resize()
    renderFrame()

    const onWindowResize = () => resize()
    window.addEventListener("resize", onWindowResize, false)

    if (!reducedMotion) {
      const animate = () => {
        animationId = requestAnimationFrame(animate)
        time += 0.05 * speed
        renderFrame()
      }
      animate()
    }

    return () => {
      window.removeEventListener("resize", onWindowResize)
      if (animationId) cancelAnimationFrame(animationId)
      if (buffer) gl.deleteBuffer(buffer)
      gl.deleteProgram(program)
      gl.deleteShader(vertexShader)
      gl.deleteShader(fragmentShader)
      if (canvas.parentElement === container) {
        container.removeChild(canvas)
      }
    }
  }, [speed])

  return (
    <div
      ref={containerRef}
      className={className}
      style={{
        width: "100%",
        height: "100%",
        background: "#000",
        overflow: "hidden",
        opacity,
        maskImage,
        WebkitMaskImage: maskImage,
        pointerEvents: "none",
      }}
    />
  )
}
