// shadcn/ui Base Nova · MIT · see docs/licenses/shadcn-ui.txt
import * as React from 'react'
import { Input as InputPrimitive } from '@base-ui/react/input'
import { cn } from '../../lib/utils'

function Input({ className, type, ...props }: React.ComponentProps<'input'>) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(
        'sc:h-8 sc:w-full sc:min-w-0 sc:rounded-lg sc:border sc:border-input sc:bg-transparent sc:px-2.5 sc:py-1 sc:text-base sc:transition-colors sc:outline-none sc:file:inline-flex sc:file:h-6 sc:file:border-0 sc:file:bg-transparent sc:file:text-sm sc:file:font-medium sc:file:text-foreground sc:placeholder:text-muted-foreground sc:focus-visible:border-ring sc:focus-visible:ring-3 sc:focus-visible:ring-ring/50 sc:disabled:pointer-events-none sc:disabled:cursor-not-allowed sc:disabled:bg-input/50 sc:disabled:opacity-50 sc:aria-invalid:border-destructive sc:aria-invalid:ring-3 sc:aria-invalid:ring-destructive/20 sc:md:text-sm sc:dark:bg-input/30 sc:dark:disabled:bg-input/80 sc:dark:aria-invalid:border-destructive/50 sc:dark:aria-invalid:ring-destructive/40',
        className,
      )}
      {...props}
    />
  )
}

export { Input }
