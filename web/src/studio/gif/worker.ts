import { createCodec, type GifMessage, type GifReply } from './codec'

const encode = createCodec()
const port = self as unknown as {
  onmessage: (event: MessageEvent<GifMessage>) => void
  postMessage: (reply: GifReply, transfers: ArrayBuffer[]) => void
}
port.onmessage = ({ data }) => {
  try {
    const chunk = encode(data)
    port.postMessage({ chunk }, chunk ? [chunk] : [])
  } catch {
    port.postMessage({ error: 'This frame could not be encoded. Try a smaller GIF.' }, [])
  }
}
