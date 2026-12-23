// shadcn/ui Base Nova · MIT · see docs/licenses/shadcn-ui.txt
import { mergeProps } from '@base-ui/react/merge-props'
import { useRender } from '@base-ui/react/use-render'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '../../lib/utils'

const badgeVariants = cva(
  'sc:group/badge sc:inline-flex sc:h-5 sc:w-fit sc:shrink-0 sc:items-center sc:justify-center sc:gap-1 sc:overflow-hidden sc:rounded-4xl sc:border sc:border-transparent sc:px-2 sc:py-0.5 sc:text-xs sc:font-medium sc:whitespace-nowrap sc:transition-colors sc:focus-visible:border-ring sc:focus-visible:ring-[3px] sc:focus-visible:ring-ring/50 sc:has-data-[icon=inline-end]:pr-1.5 sc:has-data-[icon=inline-start]:pl-1.5 sc:aria-invalid:border-destructive sc:aria-invalid:ring-destructive/20 sc:dark:aria-invalid:ring-destructive/40 sc:[&>svg]:pointer-events-none sc:[&>svg]:size-3!',
  {
    variants: {
      variant: {
        default: 'sc:bg-primary sc:text-primary-foreground sc:[a]:hover:bg-primary/80',
        secondary: 'sc:bg-secondary sc:text-secondary-foreground sc:[a]:hover:bg-secondary/80',
        destructive:
          'sc:bg-destructive/10 sc:text-destructive sc:focus-visible:ring-destructive/20 sc:dark:bg-destructive/20 sc:dark:focus-visible:ring-destructive/40 sc:[a]:hover:bg-destructive/20',
        outline:
          'sc:border-border sc:text-foreground sc:[a]:hover:bg-muted sc:[a]:hover:text-muted-foreground',
        ghost: 'sc:hover:bg-muted sc:hover:text-muted-foreground sc:dark:hover:bg-muted/50',
        link: 'sc:text-primary sc:underline-offset-4 sc:hover:underline',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
)

function Badge({
  className,
  variant = 'default',
  render,
  ...props
}: useRender.ComponentProps<'span'> & VariantProps<typeof badgeVariants>) {
  return useRender({
    defaultTagName: 'span',
    props: mergeProps<'span'>(
      {
        className: cn(badgeVariants({ variant }), className),
      },
      props,
    ),
    render,
    state: {
      slot: 'badge',
      variant,
    },
  })
}

export { Badge, badgeVariants }
