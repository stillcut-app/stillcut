// shadcn/ui Base Nova · MIT · see docs/licenses/shadcn-ui.txt
import { Accordion as AccordionPrimitive } from '@base-ui/react/accordion'
import { cn } from '../../lib/utils'

import { CaretDownIcon } from '@phosphor-icons/react/dist/ssr/CaretDown'

function Accordion({ className, ...props }: AccordionPrimitive.Root.Props) {
  return (
    <AccordionPrimitive.Root
      data-slot="accordion"
      className={cn('sc:flex sc:w-full sc:flex-col', className)}
      {...props}
    />
  )
}

function AccordionItem({ className, ...props }: AccordionPrimitive.Item.Props) {
  return (
    <AccordionPrimitive.Item
      data-slot="accordion-item"
      className={cn('sc:not-last:border-b', className)}
      {...props}
    />
  )
}

function AccordionTrigger({ className, children, ...props }: AccordionPrimitive.Trigger.Props) {
  return (
    <AccordionPrimitive.Header className="sc:flex">
      <AccordionPrimitive.Trigger
        data-slot="accordion-trigger"
        className={cn(
          'sc:group/accordion-trigger sc:relative sc:flex sc:flex-1 sc:items-start sc:justify-between sc:rounded-lg sc:border sc:border-transparent sc:py-2.5 sc:text-left sc:text-sm sc:font-medium sc:transition-colors sc:outline-none sc:hover:underline sc:focus-visible:border-ring sc:focus-visible:ring-3 sc:focus-visible:ring-ring/50 sc:focus-visible:after:border-ring sc:aria-disabled:pointer-events-none sc:aria-disabled:opacity-50 sc:**:data-[slot=accordion-trigger-icon]:ml-auto sc:**:data-[slot=accordion-trigger-icon]:size-4 sc:**:data-[slot=accordion-trigger-icon]:text-muted-foreground',
          className,
        )}
        {...props}
      >
        {children}
        <CaretDownIcon
          aria-hidden="true"
          data-slot="accordion-trigger-icon"
          className="sc:pointer-events-none sc:shrink-0 sc:transition-transform sc:group-aria-expanded/accordion-trigger:rotate-180"
        />
      </AccordionPrimitive.Trigger>
    </AccordionPrimitive.Header>
  )
}

function AccordionContent({ className, children, ...props }: AccordionPrimitive.Panel.Props) {
  return (
    <AccordionPrimitive.Panel
      data-slot="accordion-content"
      className="sc:overflow-hidden sc:text-sm sc:data-open:animate-accordion-down sc:data-closed:animate-accordion-up"
      {...props}
    >
      <div
        className={cn(
          'sc:h-(--accordion-panel-height) sc:pt-0 sc:pb-2.5 sc:data-ending-style:h-0 sc:data-starting-style:h-0 sc:[&_a]:underline sc:[&_a]:underline-offset-3 sc:[&_a]:hover:text-foreground sc:[&_p:not(:last-child)]:mb-4',
          className,
        )}
      >
        {children}
      </div>
    </AccordionPrimitive.Panel>
  )
}

export { Accordion, AccordionItem, AccordionTrigger, AccordionContent }
