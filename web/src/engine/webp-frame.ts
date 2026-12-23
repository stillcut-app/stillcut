// Some WebKit builds can decode WebP but never write it. Use one bundled,
// single-threaded encoder. Vite gives the worker and the offline shell the
// same local, content-hashed WASM URL, with no runtime CDN dependency.
/// <reference types="@jsquash/webp/emscripten-types" />
import create, { type WebPModule } from '@jsquash/webp/codec/enc/webp_enc.js'
import wasm from '@jsquash/webp/codec/enc/webp_enc.wasm?url'
import { defaultOptions } from '@jsquash/webp/meta.js'

export type FrameRequest = { width: number; height: number; quality: number; pixels: ArrayBuffer }

let codec: Promise<WebPModule> | undefined
export async function compress({ width, height, quality, pixels }: FrameRequest) {
  const instance = await (codec ??= create({ locateFile: () => wasm }))
  const data = instance.encode(new Uint8Array(pixels), width, height, {
    ...defaultOptions,
    method: quality > 0.92 ? 4 : 1,
    quality: Math.round(quality * 100),
    thread_level: 0,
    lossless: 0,
  })
  if (!data) throw new Error('The WebP encoder ran out of memory.')
  // Copy out of Emscripten memory before transferring to the main thread.
  return data.slice().buffer
}
