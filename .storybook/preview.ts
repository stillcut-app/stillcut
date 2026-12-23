import type { Preview } from '@storybook/react-vite'
import '@fontsource-variable/geist'
import '../web/src/base.css'
const preview: Preview = {
  parameters: {
    layout: 'fullscreen',
    options: { storySort: { order: ['Capture', 'Editor', 'Library', 'Controls'] } },
  },
  globalTypes: {
    appearance: {
      name: 'Theme',
      toolbar: { icon: 'paintbrush', items: ['light', 'dark'], dynamicTitle: true },
    },
  },
  initialGlobals: { appearance: 'light' },
  decorators: [
    (Story, ctx) => {
      document.documentElement.dataset.theme = ctx.globals.appearance
      return Story()
    },
  ],
}
export default preview
