import { useSyncExternalStore } from 'react'
import { MoonIcon } from '@phosphor-icons/react/dist/ssr/Moon'
import { SunIcon } from '@phosphor-icons/react/dist/ssr/Sun'
import { Monitor } from '../icons'
import { Button } from '../components/ui/button'
import { appearance, changeAppearance, watchAppearance } from '../theme'

const options = [
  ['light', 'Light', SunIcon],
  ['dark', 'Dark', MoonIcon],
  ['system', 'Match device', Monitor],
] as const

export function ThemeControl() {
  const preference = useSyncExternalStore(watchAppearance, appearance, () => 'light')
  return (
    <div role="group" aria-label="Appearance" className="site-appearance">
      {options.map(([value, name, Icon]) => (
        <Button
          key={value}
          aria-label={name}
          aria-pressed={preference === value}
          title={name}
          variant="ghost"
          size="icon"
          onClick={() => changeAppearance(value)}
        >
          <Icon size={17} aria-hidden="true" weight={preference === value ? 'duotone' : 'regular'} />
        </Button>
      ))}
    </div>
  )
}
