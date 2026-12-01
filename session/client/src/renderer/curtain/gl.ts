// The scene-change clouds' own small WebGL2 canvas. Its own context, not the engine's: on a
// first join the clouds are up before the engine exists, and they cover the engine's canvas
// rather than draw into it. Screen space throughout — two banks close from the left and right,
// their density the scene's fog look (`cloudNoise`, the same strata the living fog draws), their
// edge soft, with a thin darker rim and the map dimming a little ahead of them.
import { CLOUD_NOISE_GLSL } from '../../modules/fog/cloudNoise';
import type { PackedLook } from './look';

/**
 * The canvas is drawn at this share of its CSS size and stretched. The clouds are soft all
 * through and the rim is tens of pixels wide, so a quarter of the fragments costs nothing seen.
 */
export const RESOLUTION = 0.5;

/** How many cloud units the screen's height spans: the living fog's cells, at about a table's zoom. */
const SPAN = 1.5;

const VERTEX = /* glsl */ `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform float uCover;
uniform float uTime;
uniform float uAspect;
// 0: the look the clouds closed in; 1: the one they part in. Between, both are drawn and mixed.
uniform float uMix;
// Two looks' three layers each, packed as the living fog packs them: (type, strength, scale,
// speed) and (angle, tint).
uniform vec4 uLayerA[6];
uniform vec4 uLayerB[6];
uniform vec3 uBase[2];
uniform float uWind[2];

${CLOUD_NOISE_GLSL}

  // One look's cloud at p: the living fog's own layer stack — its density 0..1, and its colour
  // mixed up from the base, one tint per layer.
  void cloudAt(int k, vec2 p, out float den, out vec3 col) {
    float t = uTime * uWind[k];
    vec2 wp = p * 1.6 + vec2(t * 0.012, -t * 0.004);
    vec2 w = vec2(fbm(wp), fbm(wp + vec2(5.2, 1.3))) - 0.5;
    float wsum = 0.0;
    den = 0.0;
    col = uBase[k];
    for (int i = 0; i < 3; i++) {
      vec4 a = uLayerA[k * 3 + i];
      vec4 b = uLayerB[k * 3 + i];
      vec2 dir = vec2(cos(b.x), sin(b.x));
      float ni = layerNoise(int(a.x + 0.5), p * a.z + dir * (t * a.w) + 0.6 * w, dir);
      den += a.y * ni;
      wsum += a.y;
      col = mix(col, b.yzw, a.y * (0.15 + 0.85 * smoothstep(0.25, 0.90, ni)));
    }
    den = clamp(den / max(wsum, 0.05), 0.0, 1.0);
  }

void main() {
  vec2 c = vUv - 0.5;
  // Two banks, from the left and right sides: 0 down the middle, 1 at either edge.
  float d = abs(c.x) * 2.0;
  // The billows drift toward the middle as the banks close.
  vec2 p = c * vec2(uAspect, 1.0) * ${SPAN.toFixed(3)} * (1.0 - 0.22 * uCover);
  float den;
  vec3 col;
  if (uMix <= 0.0) {
    cloudAt(0, p, den, col);
  } else if (uMix >= 1.0) {
    cloudAt(1, p, den, col);
  } else {
    float d0, d1;
    vec3 c0, c1;
    cloudAt(0, p, d0, c0);
    cloudAt(1, p, d1, c1);
    den = mix(d0, d1, uMix);
    col = mix(c0, c1, uMix);
  }
  // The bank's front: where it has reached, pushed on by its own billows so the edge is cloud,
  // not a line. Cover 0 holds it past both sides of the screen, cover 1 past the middle.
  float front = d + den * 0.5 - 0.25;
  float edge = mix(1.4, -0.4, uCover);
  float cov = smoothstep(edge - 0.05, edge + 0.05, front);
  // Deeper in the bank and thicker in the cloud, the lighter it reads; thin cloud is its shade.
  float inside = clamp((front - edge) / 0.35, 0.0, 1.0);
  float shade = clamp(den * 0.75 + inside * 0.45, 0.0, 1.0);
  vec3 cloud = col * mix(0.72, 1.0, shade);
  float rim = 1.0 - smoothstep(0.0, 0.035, front - edge);
  cloud *= 1.0 - 0.22 * rim * cov;
  // The map dims a little ahead of the bank — black under the cloud, gone at no cover at all so
  // the last frame of a parting hands over to the bare map with nothing left to snap away.
  float dim = 0.35 * smoothstep(edge - 0.25, edge, front) * smoothstep(0.0, 0.15, uCover);
  outColor = vec4(cloud * cov, cov + dim * (1.0 - cov));
}`;

export interface CurtainFrame {
  cover: number;
  /** Seconds, for the drift. */
  time: number;
  /** 0..1 from the first look to the second. */
  mix: number;
}

export interface CurtainGL {
  /** The two looks the clouds draw in: the one they closed in, and the one they part in. */
  setLooks(from: PackedLook, to: PackedLook): void;
  draw(frame: CurtainFrame): void;
  /** Drop the drawing buffer to one pixel while nothing is drawn. */
  release(): void;
  destroy(): void;
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
  console.warn('[curtain] shader did not compile:', gl.getShaderInfoLog(shader));
  gl.deleteShader(shader);
  return null;
}

function context(canvas: HTMLCanvasElement): WebGL2RenderingContext | null {
  try {
    return canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false });
  } catch {
    return null;
  }
}

/** Null where WebGL2 is missing or the shader will not build: the caller fades flat instead. */
export function createCurtainGL(canvas: HTMLCanvasElement): CurtainGL | null {
  const gl = context(canvas);
  if (!gl) return null;
  const vs = compile(gl, gl.VERTEX_SHADER, VERTEX);
  const fs = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
  const program = gl.createProgram();
  if (!vs || !fs || !program) return null;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn('[curtain] shader did not link:', gl.getProgramInfoLog(program));
    gl.deleteProgram(program);
    return null;
  }
  gl.useProgram(program);

  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(program, 'aPos');
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  const at = (name: string): WebGLUniformLocation | null => gl.getUniformLocation(program, name);
  const u = {
    cover: at('uCover'),
    time: at('uTime'),
    aspect: at('uAspect'),
    mix: at('uMix'),
    layerA: at('uLayerA'),
    layerB: at('uLayerB'),
    base: at('uBase'),
    wind: at('uWind'),
  };
  const layerA = new Float32Array(24);
  const layerB = new Float32Array(24);

  return {
    setLooks(from, to) {
      layerA.set(from.layerA, 0);
      layerA.set(to.layerA, 12);
      layerB.set(from.layerB, 0);
      layerB.set(to.layerB, 12);
      gl.uniform4fv(u.layerA, layerA);
      gl.uniform4fv(u.layerB, layerB);
      gl.uniform3fv(u.base, [...from.base, ...to.base]);
      gl.uniform1fv(u.wind, [from.wind, to.wind]);
    },
    draw({ cover, time, mix }) {
      if (gl.isContextLost()) return;
      const width = Math.max(1, Math.round(canvas.clientWidth * RESOLUTION));
      const height = Math.max(1, Math.round(canvas.clientHeight * RESOLUTION));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      gl.viewport(0, 0, width, height);
      gl.uniform1f(u.cover, cover);
      gl.uniform1f(u.time, time);
      gl.uniform1f(u.aspect, width / height);
      gl.uniform1f(u.mix, mix);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    release() {
      canvas.width = 1;
      canvas.height = 1;
    },
    // The context itself is left to go with the canvas: a canvas hands a lost context back to
    // every later `getContext`, and a remount (Strict Mode's included) attaches to the same one.
    destroy() {
      gl.deleteBuffer(quad);
      gl.deleteProgram(program);
    },
  };
}
