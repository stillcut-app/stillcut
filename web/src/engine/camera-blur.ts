import type { CameraMotion, Geometry } from './geometry'
import { context } from './visuals'

// The texture contains the current cropped, masked and annotated plane only.
// Homogeneous coordinates interpolate linearly over the screen rectangle.
// Divide here to recover the movement at each fragment, including roll/tilt.
export const blurVertex = `
  attribute vec2 pos;
  attribute vec3 center;
  attribute vec3 older;
  attribute vec3 newer;
  varying highp vec3 middle, past, future;
  void main() {
    gl_Position = vec4(pos, 0., 1.);
    middle = center;
    past = older;
    future = newer;
  }
`
export const blurFragment = `
  precision highp float;
  uniform sampler2D plane;
  uniform vec2 pixels;
  uniform float shutter;
  uniform float budget;
  varying highp vec3 middle, past, future;

  vec4 samplePlane(vec2 uv) {
    // When the card moves across a backdrop, its outside edge should soften
    // too. Do not clamp a border texel across the entire background.
    vec2 inset = min(uv, 1. - uv) * pixels;
    float coverage = clamp(min(inset.x, inset.y) + .5, 0., 1.);
    return texture2D(plane, uv) * coverage;
  }

  void main() {
    if (min(middle.z, min(past.z, future.z)) <= 0.) discard;
    vec2 uv = middle.xy / middle.z;
    vec2 delta = (future.xy / future.z - past.xy / past.z) * (.5 * shutter);
    if (any(greaterThan(abs(uv - .5), .5 + abs(delta) + .5 / pixels))) discard;
    float radius = length(delta * pixels);
    vec4 sum = samplePlane(uv);
    float weight = 1.;
    if (radius > .3) {
      // A centered, tapered shutter. Hold the focal point still and use
      // more taps as we move away from it. The loop bound is WebGL 1 safe.
      float extent = min(radius, budget) + 1.;
      vec2 stepUV = delta / extent;
      for (int i = 1; i <= 12; ++i) {
        float j = float(i);
        if (j >= extent) break;
        float a = 1. - (j * j) / (extent * extent);
        sum += a * (samplePlane(uv - stepUV * j) + samplePlane(uv + stepUV * j));
        weight += 2. * a;
      }
    }
    gl_FragColor = sum / weight;
  }
`

// Share the perspective path's texture and position buffer. No readback,
// framebuffer allocation or full-size per-tap surface on the GPU path.
export function blurPass(gl: WebGLRenderingContext, program: WebGLProgram) {
  const vertices = new Float32Array(4 * 11)
  const pixels = gl.getUniformLocation(program, 'pixels')
  const shutter = gl.getUniformLocation(program, 'shutter')
  const budget = gl.getUniformLocation(program, 'budget')
  return {
    program,
    draw(w: number, h: number, center: Geometry, motion: CameraMotion, preview: boolean) {
      const poses = [center, motion.from, motion.to]
      let index = 0
      for (let i = 0; i < 4; ++i) {
        const x = i & 1 ? motion.right : motion.left
        const y = i & 2 ? motion.bottom : motion.top
        vertices[index++] = (2 * x) / w - 1
        vertices[index++] = 1 - (2 * y) / h
        for (const pose of poses) {
          const p = pose.planePoint(x, y)
          vertices[index++] = p.u
          vertices[index++] = p.v
          vertices[index++] = p.w
        }
      }
      gl.useProgram(program)
      gl.uniform2f(pixels, center.width * center.scale, center.height * center.scale)
      gl.uniform1f(shutter, motion.shutter)
      gl.uniform1f(budget, preview ? 6 : 12)
      gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.DYNAMIC_DRAW)
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 44, 0)
      for (let i = 1; i < 4; i++) {
        gl.enableVertexAttribArray(i)
        gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 44, 8 + (i - 1) * 12)
      }
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
      gl.disableVertexAttribArray(2)
      gl.disableVertexAttribArray(3)
    },
  }
}

// Software WebViews draw a compact set of exact camera poses. Composite
// premultiplied samples onto a separate transparent surface to preserve the
// backdrop and PNG alpha. Project a tilted sample before accumulation so the
// overlaps between software tiles never brighten into a grid.
export class SoftwareShutter {
  private sum = document.createElement('canvas')
  private tile = document.createElement('canvas')

  draw(
    ctx: CanvasRenderingContext2D,
    plane: HTMLCanvasElement,
    center: Geometry,
    motion: CameraMotion,
    preview: boolean,
    project: (ctx: CanvasRenderingContext2D, plane: HTMLCanvasElement, g: Geometry) => void,
  ) {
    const { width, height } = ctx.canvas
    const sum = context(this.sum, width, height)
    const tilted = center.tilted || motion.from.tilted || motion.to.tilted
    const half = Math.min(Math.ceil(motion.span / 2), tilted ? (preview ? 1 : 3) : preview ? 3 : 6)
    // The integer tap weights always add up to 255, including on 8-bit canvases.
    const weight = (i: number) => 1 - (i / (half + 1)) ** 2
    let total = 1
    for (let i = 1; i <= half; i++) total += 2 * weight(i)
    let accumulated = 0,
      alpha = 0
    sum.clearRect(0, 0, width, height)
    sum.save()
    sum.globalCompositeOperation = 'lighter'
    for (let i = -half; i <= half; i++) {
      const pose = motion.sample(i / (half + 1))
      accumulated += weight(i)
      const next = Math.round((255 * accumulated) / total)
      sum.globalAlpha = (next - alpha) / 255
      alpha = next
      if (pose.tilted) {
        const sample = context(this.tile, width, height)
        sample.clearRect(0, 0, width, height)
        project(sample, plane, pose)
        sum.drawImage(this.tile, 0, 0)
      } else {
        sum.save()
        sum.translate(pose.cx, pose.cy)
        sum.rotate(pose.theta)
        const w = pose.width * pose.scale,
          h = pose.height * pose.scale
        sum.drawImage(plane, -w / 2, -h / 2, w, h)
        sum.restore()
      }
    }
    sum.restore()
    ctx.drawImage(this.sum, 0, 0)
  }

  dispose() {
    this.tile.width = this.tile.height = this.sum.width = this.sum.height = 0
  }
}
