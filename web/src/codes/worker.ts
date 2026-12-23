import jsQR from 'jsqr'

// Keep untrusted QR contents local. No link resolution, Wi-Fi join or other action.
self.onmessage = (event: MessageEvent<{ pixels: Uint8ClampedArray; width: number; height: number }>) => {
  try {
    const { pixels, width, height } = event.data
    const code = jsQR(pixels, width, height, { inversionAttempts: 'attemptBoth' })
    self.postMessage({ text: code?.data ?? '' })
  } catch {
    self.postMessage({ error: true })
  }
}
