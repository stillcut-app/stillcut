import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// Isolate shadcn's Tailwind classes from the desktop editor and preview canvas.
const merge = extendTailwindMerge({ prefix: 'sc' })
export function cn(...inputs: ClassValue[]) {
  return merge(clsx(inputs))
}
