// shadcn/ui Base Nova · MIT · see docs/licenses/shadcn-ui.txt
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '../../lib/utils'

const buttonVariants = cva(
  "sc:group/button sc:inline-flex sc:shrink-0 sc:items-center sc:justify-center sc:rounded-lg sc:border sc:border-transparent sc:bg-clip-padding sc:text-sm sc:font-medium sc:whitespace-nowrap sc:transition-colors sc:outline-none sc:select-none sc:focus-visible:border-ring sc:focus-visible:ring-3 sc:focus-visible:ring-ring/50 sc:active:not-aria-[haspopup]:translate-y-px sc:disabled:pointer-events-none sc:disabled:opacity-50 sc:aria-invalid:border-destructive sc:aria-invalid:ring-3 sc:aria-invalid:ring-destructive/20 sc:dark:aria-invalid:border-destructive/50 sc:dark:aria-invalid:ring-destructive/40 sc:[&_svg]:pointer-events-none sc:[&_svg]:shrink-0 sc:[&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'sc:bg-primary sc:text-primary-foreground sc:hover:bg-primary/80',
        outline:
          'sc:border-border sc:bg-background sc:hover:bg-muted sc:hover:text-foreground sc:aria-expanded:bg-muted sc:aria-expanded:text-foreground sc:dark:border-input sc:dark:bg-input/30 sc:dark:hover:bg-input/50',
        secondary:
          'sc:bg-secondary sc:text-secondary-foreground sc:hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)] sc:aria-expanded:bg-secondary sc:aria-expanded:text-secondary-foreground',
        ghost:
          'sc:hover:bg-muted sc:hover:text-foreground sc:aria-expanded:bg-muted sc:aria-expanded:text-foreground sc:dark:hover:bg-muted/50',
        destructive:
          'sc:bg-destructive/10 sc:text-destructive sc:hover:bg-destructive/20 sc:focus-visible:border-destructive/40 sc:focus-visible:ring-destructive/20 sc:dark:bg-destructive/20 sc:dark:hover:bg-destructive/30 sc:dark:focus-visible:ring-destructive/40',
        link: 'sc:text-primary sc:underline-offset-4 sc:hover:underline',
      },
      size: {
        default:
          'sc:h-8 sc:gap-1.5 sc:px-2.5 sc:has-data-[icon=inline-end]:pr-2 sc:has-data-[icon=inline-start]:pl-2',
        xs: "sc:h-6 sc:gap-1 sc:rounded-[min(var(--sc-radius-md),10px)] sc:px-2 sc:text-xs sc:in-data-[slot=button-group]:rounded-lg sc:has-data-[icon=inline-end]:pr-1.5 sc:has-data-[icon=inline-start]:pl-1.5 sc:[&_svg:not([class*='size-'])]:size-3",
        sm: "sc:h-7 sc:gap-1 sc:rounded-[min(var(--sc-radius-md),12px)] sc:px-2.5 sc:text-[0.8rem] sc:in-data-[slot=button-group]:rounded-lg sc:has-data-[icon=inline-end]:pr-1.5 sc:has-data-[icon=inline-start]:pl-1.5 sc:[&_svg:not([class*='size-'])]:size-3.5",
        lg: 'sc:h-9 sc:gap-1.5 sc:px-2.5 sc:has-data-[icon=inline-end]:pr-2 sc:has-data-[icon=inline-start]:pl-2',
        icon: 'sc:size-8',
        'icon-xs':
          "sc:size-6 sc:rounded-[min(var(--sc-radius-md),10px)] sc:in-data-[slot=button-group]:rounded-lg sc:[&_svg:not([class*='size-'])]:size-3",
        'icon-sm':
          'sc:size-7 sc:rounded-[min(var(--sc-radius-md),12px)] sc:in-data-[slot=button-group]:rounded-lg',
        'icon-lg': 'sc:size-9',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

function Button({
  className,
  variant = 'default',
  size = 'default',
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
