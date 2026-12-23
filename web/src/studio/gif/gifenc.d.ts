declare module 'gifenc/dist/gifenc.esm.js' {
  export function quantize(rgba: Uint8Array, colors: number, settings: { format: 'rgb444' }): number[][]
  export function applyPalette(rgba: Uint8Array, palette: number[][], format: 'rgb444'): Uint8Array
  export function GIFEncoder(options: { auto: false }): {
    reset(): void
    writeHeader(): void
    writeFrame(
      indices: Uint8Array,
      width: number,
      height: number,
      options: {
        first: boolean
        repeat: number
        delay: number
        palette: number[][]
        transparent: boolean
        transparentIndex: number
        dispose: number
      },
    ): void
    finish(): void
    bytes(): Uint8Array<ArrayBuffer>
  }
}
