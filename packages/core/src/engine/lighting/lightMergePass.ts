import { Container, Mesh, MeshGeometry, Shader, Texture, type RenderTexture } from 'pixi.js'
import type { RenderEngine } from '../RenderEngine'
import { MERGE_P, MIN_ROOM, SOFT_TOP_KNEE } from '../../shared/lightMerge'

/** A number as GLSL reads a float: always with its point. */
const f = (n: number): string => n.toFixed(8)

const VERTEX_SRC = `
  in vec2 aPosition;
  in vec2 aUV;
  out vec2 vUV;
  uniform mat3 uProjectionMatrix;
  uniform mat3 uWorldTransformMatrix;
  uniform mat3 uTransformMatrix;
  void main() {
    mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
    gl_Position = vec4((mvp * vec3(aPosition, 1.0)).xy, 0.0, 1.0);
    vUV = aUV;
  }
`

// The precision lines come first: Pixi puts its own mediump one over a source that starts with
// anything else, and lowp samplers, which on some phones cannot carry a half-float buffer.
const PRECISION = `precision highp float;
  precision highp sampler2D;`

// The lights' weights summed in alpha and weight times colour in rgb, turned into the merged light.
const RESOLVE_SRC = `${PRECISION}
  in vec2 vUV;
  out vec4 finalColor;
  uniform sampler2D uAcc;
  void main() {
    vec4 sw = texture(uAcc, vUV);
    vec3 light = sw.a > 0.000001 ? sw.rgb * pow(sw.a, ${f(1 / MERGE_P - 1)}) : vec3(0.0);
    finalColor = vec4(light, 1.0);
  }
`

// One pass of Pixi's own blur (BlurFilterPass, kernel 5), on a half-float buffer: a filter's
// textures are 8-bit, which would clip the merged light.
const BLUR_SRC = `${PRECISION}
  in vec2 vUV;
  out vec4 finalColor;
  uniform sampler2D uSource;
  uniform vec2 uDir;
  uniform vec4 uClamp;
  vec4 tap(float i) {
    return texture(uSource, clamp(vUV + uDir * i, uClamp.xy, uClamp.zw));
  }
  void main() {
    finalColor = tap(-2.0) * 0.153388
      + tap(-1.0) * 0.221461
      + tap(0.0) * 0.250301
      + tap(1.0) * 0.221461
      + tap(2.0) * 0.153388;
  }
`

// The static and the hot light joined, eased off inside the room the grade under them leaves,
// and laid over the grade already drawn. vUV is in camera units here. See `joinLight`, `softTop`.
const JOIN_SRC = `${PRECISION}
  in vec2 vUV;
  out vec4 finalColor;
  uniform sampler2D uStatic;
  uniform sampler2D uHot;
  uniform sampler2D uGrade;
  uniform vec4 uStaticMap;
  uniform vec4 uHotMap;
  uniform vec3 uLevelGrade;
  uniform float uHasHot;
  void main() {
    vec2 at = vUV * uStaticMap.xy + uStaticMap.zw;
    float on = step(0.0, at.x) * step(at.x, 1.0) * step(0.0, at.y) * step(at.y, 1.0);
    vec3 light = max(texture(uStatic, at).rgb, vec3(0.0)) * on;
    vec3 grade = mix(uLevelGrade, texture(uGrade, at).rgb, on);
    if (uHasHot > 0.5) {
      vec3 hot = max(texture(uHot, vUV * uHotMap.xy + uHotMap.zw).rgb, vec3(0.0));
      light = pow(pow(light, vec3(${f(MERGE_P)})) + pow(hot, vec3(${f(MERGE_P)})), vec3(${f(1 / MERGE_P)}));
    }
    vec3 share = light / max(vec3(1.0) - grade, vec3(${f(MIN_ROOM)}));
    float x = max(share.r, max(share.g, share.b));
    float top = x <= ${f(SOFT_TOP_KNEE)}
      ? x
      : ${f(SOFT_TOP_KNEE)} + ${f(1 - SOFT_TOP_KNEE)} * (1.0 - exp(-(x - ${f(SOFT_TOP_KNEE)}) / ${f(1 - SOFT_TOP_KNEE)}));
    finalColor = vec4(x > 0.000001 ? light * (top / x) : vec3(0.0), 0.0);
  }
`

/** Where a buffer lies in the final pass, in camera units. */
export interface JoinRect {
  x: number
  y: number
  width: number
  height: number
}

const quad = (): MeshGeometry =>
  new MeshGeometry({
    positions: new Float32Array(8),
    uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  })

/** Writes a `w`×`h` rect from the origin into one of a quad's buffers. */
function writeRect(geometry: MeshGeometry, attribute: 'aPosition' | 'aUV', w: number, h: number): void {
  const buffer = geometry.getBuffer(attribute)
  ;(buffer.data as Float32Array).set([0, 0, w, 0, w, h, 0, h])
  buffer.update()
}

/** `uv = pos × map.xy + map.zw` for a buffer lying over `rect`. */
function writeMap(map: Float32Array, rect: JoinRect): void {
  map[0] = 1 / rect.width
  map[1] = 1 / rect.height
  map[2] = -rect.x / rect.width
  map[3] = -rect.y / rect.height
}

/**
 * The passes the lighting's half-float path adds round the pooled lights: the accumulated
 * weights resolved into merged light, the penumbra over that, and the mesh that joins the
 * static and the hot light over the grade in the final pass. The maths is `shared/lightMerge`.
 */
export class LightMergePass {
  /** The final pass's child that lays the light over the grade (`setJoin`). */
  readonly joinMesh: Mesh<MeshGeometry, Shader>
  private engine: RenderEngine
  /** The buffer-sized quad the resolve and the blur share. */
  private bufferQuad = quad()
  private quadWidth = 0
  private quadHeight = 0
  private joinQuad = quad()
  private joinWidth = 0
  private joinHeight = 0
  private resolveShader: Shader
  private blurShader: Shader
  private joinShader: Shader
  // Rendered through roots of their own: a render target's root is drawn without its own transform.
  private resolveRoot = new Container()
  private blurRoot = new Container()

  constructor(engine: RenderEngine) {
    this.engine = engine
    const empty = Texture.EMPTY.source
    this.resolveShader = Shader.from({
      gl: { vertex: VERTEX_SRC, fragment: RESOLVE_SRC },
      resources: { uAcc: empty },
    })
    this.blurShader = Shader.from({
      gl: { vertex: VERTEX_SRC, fragment: BLUR_SRC },
      resources: {
        blurUniforms: {
          uDir: { value: new Float32Array(2), type: 'vec2<f32>' },
          uClamp: { value: new Float32Array(4), type: 'vec4<f32>' },
        },
        uSource: empty,
      },
    })
    this.joinShader = Shader.from({
      gl: { vertex: VERTEX_SRC, fragment: JOIN_SRC },
      resources: {
        joinUniforms: {
          uStaticMap: { value: new Float32Array(4), type: 'vec4<f32>' },
          uHotMap: { value: new Float32Array(4), type: 'vec4<f32>' },
          uLevelGrade: { value: new Float32Array(3), type: 'vec3<f32>' },
          uHasHot: { value: 0, type: 'f32' },
        },
        uStatic: empty,
        uHot: empty,
        uGrade: empty,
      },
    })

    this.resolveRoot.label = 'lightResolve'
    const resolveMesh = new Mesh({ geometry: this.bufferQuad, shader: this.resolveShader })
    resolveMesh.blendMode = 'none'
    this.resolveRoot.addChild(resolveMesh)

    this.blurRoot.label = 'lightBlur'
    const blurMesh = new Mesh({ geometry: this.bufferQuad, shader: this.blurShader })
    blurMesh.blendMode = 'none'
    this.blurRoot.addChild(blurMesh)

    this.joinMesh = new Mesh({ geometry: this.joinQuad, shader: this.joinShader })
    this.joinMesh.label = 'lightJoin'
    this.joinMesh.blendMode = 'add'
  }

  private sizeQuad(width: number, height: number): void {
    if (width === this.quadWidth && height === this.quadHeight) return
    this.quadWidth = width
    this.quadHeight = height
    writeRect(this.bufferQuad, 'aPosition', width, height)
  }

  /** The weights summed in `acc` as merged light in `target`, both `width`×`height`. */
  resolve(acc: RenderTexture, target: RenderTexture, width: number, height: number): void {
    this.sizeQuad(width, height)
    this.resolveShader.resources.uAcc = acc.source
    this.engine.renderToTexture(this.resolveRoot, target, true, 'live')
  }

  /**
   * Blurs `target` as a Pixi BlurFilter of `strength` and `quality` does: that many passes across,
   * then as many down, each at half the spacing of the one before. They go to and fro between
   * `target` and `scratch`; there is an even number of them, so the result is in `target`.
   */
  blur(target: RenderTexture, scratch: RenderTexture, width: number, height: number, strength: number, quality: number): void {
    this.sizeQuad(width, height)
    const { uDir, uClamp } = this.blurShader.resources.blurUniforms.uniforms as { uDir: Float32Array; uClamp: Float32Array }
    uClamp[0] = 0.5 / width
    uClamp[1] = 0.5 / height
    uClamp[2] = 1 - 0.5 / width
    uClamp[3] = 1 - 0.5 / height
    let sum = 0
    for (let i = 0; i < quality; i++) sum += 0.25 ** i
    const first = strength / Math.sqrt(sum)
    let from = target
    let to = scratch
    for (let pass = 0; pass < 2 * quality; pass++) {
      const across = pass < quality
      const spacing = first * 0.5 ** (pass % quality)
      uDir[0] = across ? spacing / width : 0
      uDir[1] = across ? 0 : spacing / height
      this.blurShader.resources.uSource = from.source
      this.engine.renderToTexture(this.blurRoot, to, true, 'live')
      const swap = from
      from = to
      to = swap
    }
  }

  /**
   * What the final pass joins: the static light and the grade over `stat`, the hot light over
   * `hot` when there is any, and the level's grade (0..255) for the view round the static rect.
   */
  setJoin(
    width: number,
    height: number,
    stat: JoinRect & { light: RenderTexture; grade: RenderTexture },
    hot: (JoinRect & { light: RenderTexture }) | null,
    levelGrade: readonly [number, number, number],
  ): void {
    if (width !== this.joinWidth || height !== this.joinHeight) {
      this.joinWidth = width
      this.joinHeight = height
      writeRect(this.joinQuad, 'aPosition', width, height)
      writeRect(this.joinQuad, 'aUV', width, height)
    }
    const { resources } = this.joinShader
    const uniforms = resources.joinUniforms.uniforms as {
      uStaticMap: Float32Array
      uHotMap: Float32Array
      uLevelGrade: Float32Array
      uHasHot: number
    }
    resources.uStatic = stat.light.source
    resources.uGrade = stat.grade.source
    resources.uHot = hot ? hot.light.source : Texture.EMPTY.source
    writeMap(uniforms.uStaticMap, stat)
    if (hot) writeMap(uniforms.uHotMap, hot)
    uniforms.uHasHot = hot ? 1 : 0
    for (let i = 0; i < 3; i++) uniforms.uLevelGrade[i] = levelGrade[i]! / 255
  }

  /** Lets go of every buffer, before any is destroyed: Pixi warns of one still bound to a shader. */
  release(): void {
    const empty = Texture.EMPTY.source
    this.resolveShader.resources.uAcc = empty
    this.blurShader.resources.uSource = empty
    this.joinShader.resources.uStatic = empty
    this.joinShader.resources.uHot = empty
    this.joinShader.resources.uGrade = empty
  }

  /** Frees everything but `joinMesh`, which goes with the root it was added to, before this. */
  destroy(): void {
    this.resolveRoot.destroy({ children: true })
    this.blurRoot.destroy({ children: true })
    for (const shader of [this.resolveShader, this.blurShader, this.joinShader]) shader.destroy()
    this.bufferQuad.destroy(true)
    this.joinQuad.destroy(true)
  }
}
