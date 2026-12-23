import type { StorybookConfig } from '@storybook/react-vite'
const config: StorybookConfig = {
  stories: ['../workshop/**/*.stories.tsx'],
  framework: '@storybook/react-vite',
  staticDirs: ['../web/public'],
  typescript: { reactDocgen: false },
  core: { disableTelemetry: true },
}
export default config
