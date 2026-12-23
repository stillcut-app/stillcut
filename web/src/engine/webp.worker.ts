import { compress, type FrameRequest } from './webp-frame'

const scope = self as unknown as {
  onmessage: (event: MessageEvent<FrameRequest>) => void
  postMessage: (data: ArrayBuffer | null, transfer?: Transferable[]) => void
}

scope.onmessage = async ({ data }) => {
  try {
    const bytes = await compress(data)
    scope.postMessage(bytes, [bytes])
  } catch {
    scope.postMessage(null)
  }
}
