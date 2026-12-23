import { blurFragment, blurPass, blurVertex, SoftwareShutter } from './camera-blur'
import type { CameraMotion, Geometry } from './geometry'

function link(gl: WebGLRenderingContext, vertex: string, fragment: string, attributes: string[]) {
  const program = gl.createProgram()
  if (!program) return null
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)
    if (!shader) {
      gl.deleteProgram(program)
      return null
    }
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  attributes.forEach((name, index) => gl.bindAttribLocation(program, index, name))
  gl.linkProgram(program)
  if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program
  gl.deleteProgram(program)
  return null
}

/**
 * The image and its annotations form a single plane. Project the four
 * corners in homogeneous coordinates and let the GPU interpolate texture
 * coordinates. Allocated only for shots using a 3D transform or blur.
 */
function renderer(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl', {
    antialias: true,
    depth: false,
    stencil: false,
    alpha: true,
    premultipliedAlpha: true,
  })
  if (!gl) return null
  const program = link(
    gl,
    `
    attribute vec3 pos;
    attribute vec2 coord;
    varying highp vec2 uv;
    void main() {
      gl_Position = vec4(pos.xy * pos.z, 0., pos.z);
      uv = coord;
    }`,
    `
    precision highp float;
    uniform sampler2D plane;
    varying highp vec2 uv;
    void main() { gl_FragColor = texture2D(plane, uv); }
    `,
    ['pos', 'coord'],
  )
  if (!program) return null
  let blur: ReturnType<typeof blurPass> | null | undefined
  const buffer = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.enableVertexAttribArray(0)
  gl.enableVertexAttribArray(1)
  const texture = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
  const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE)
  const vertices = new Float32Array(20)
  let width = 0,
    height = 0
  return {
    draw(
      ctx: CanvasRenderingContext2D,
      plane: HTMLCanvasElement,
      geometry: Geometry,
      upload: boolean,
      motion: CameraMotion | undefined,
      preview: boolean,
    ) {
      const w = ctx.canvas.width,
        h = ctx.canvas.height
      if (gl.isContextLost() || Math.max(w, h, plane.width, plane.height) > limit) {
        width = 0
        return false
      }
      if (motion && blur === undefined) {
        const shader = link(gl, blurVertex, blurFragment, ['pos', 'center', 'older', 'newer'])
        blur = shader && blurPass(gl, shader)
      }
      if (motion && !blur) {
        width = 0
        return false
      }
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
      }
      gl.viewport(0, 0, w, h)
      gl.clear(gl.COLOR_BUFFER_BIT)
      if (width !== plane.width || height !== plane.height) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, plane)
        width = plane.width
        height = plane.height
      } else if (upload) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, plane)
      }
      if (motion && blur) {
        blur.draw(w, h, geometry, motion, preview)
      } else {
        for (let i = 0; i < 4; ++i) {
          const u = i % 2,
            v = i >> 1
          const p = geometry.projectPoint(u * geometry.width, v * geometry.height)
          const offset = i * 5
          vertices[offset] = (2 * p.x) / w - 1
          vertices[offset + 1] = 1 - (2 * p.y) / h
          vertices[offset + 2] = p.w
          vertices[offset + 3] = u
          vertices[offset + 4] = v
        }
        gl.useProgram(program)
        gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.DYNAMIC_DRAW)
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0)
        gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12)
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
      }
      ctx.drawImage(canvas, 0, 0)
      return true
    },
    dispose() {
      gl.deleteTexture(texture)
      gl.deleteBuffer(buffer)
      gl.deleteProgram(program)
      if (blur) gl.deleteProgram(blur.program)
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    },
  }
}

// A software fallback for WebViews with graphics acceleration disabled.
// Each tile samples the same projective transform used for hit testing.
function tilePlane(ctx: CanvasRenderingContext2D, plane: HTMLCanvasElement, g: Geometry, live = false) {
  // In a software WebView the old maximum was 1,764 draw calls per pose.
  // Keep full precision at steep angles, on pause and in every export.
  const moderate = live && Math.max(Math.abs(g.tx), Math.abs(g.ty)) < 30
  const step = moderate ? 68 : 40
  const limit = moderate ? 24 : 42
  const cols = Math.max(8, Math.min(limit, Math.ceil(plane.width / step)))
  const rows = Math.max(8, Math.min(limit, Math.ceil(plane.height / step)))
  const tw = g.width / cols,
    th = g.height / rows
  const sw = plane.width / cols,
    sh = plane.height / rows
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      const m = g.projectPoint(tw * (i + 0.5), th * (j + 0.5))
      const a = g.projectPoint(tw * i, th * (j + 0.5))
      const b = g.projectPoint(tw * (i + 0.5), th * j)
      ctx.save()
      ctx.setTransform(
        ((m.x - a.x) * 2) / tw,
        ((m.y - a.y) * 2) / tw,
        ((m.x - b.x) * 2) / th,
        ((m.y - b.y) * 2) / th,
        m.x,
        m.y,
      )
      const pad = 0.92 / g.scale
      ctx.drawImage(plane, i * sw, j * sh, sw, sh, -tw / 2 - pad, -th / 2 - pad, tw + 2 * pad, th + 2 * pad)
      ctx.restore()
    }
}

function playbackTiles(ctx: CanvasRenderingContext2D, plane: HTMLCanvasElement, g: Geometry) {
  tilePlane(ctx, plane, g, true)
}

export class Perspective {
  readonly surface = document.createElement('canvas')
  readonly plane = document.createElement('canvas')
  private readonly gpu = renderer(this.surface)
  private shutter?: SoftwareShutter

  composite(
    ctx: CanvasRenderingContext2D,
    g: Geometry,
    upload: boolean,
    motion?: CameraMotion,
    preview = false,
    live = false,
  ) {
    if (this.gpu?.draw(ctx, this.plane, g, upload, motion, preview)) return
    const project = live ? playbackTiles : tilePlane
    if (motion) {
      this.shutter ??= new SoftwareShutter()
      this.shutter.draw(ctx, this.plane, g, motion, preview, project)
    } else project(ctx, this.plane, g)
  }

  dispose() {
    this.gpu?.dispose()
    this.shutter?.dispose()
    this.surface.width = this.surface.height = this.plane.width = this.plane.height = 0
  }
}
