import { defineManifest } from '@crxjs/vite-plugin'
import packageData from '../package.json'
import { PLATFORMS } from './platforms'

const booking = PLATFORMS.booking

export default defineManifest({
  name: 'Booking Manager Assistant',
  description:
    'Automates Booking.com availability changes from a local API through a browser extension bridge.',
  version: packageData.version,
  manifest_version: 3,
  action: {
    default_title: 'Booking Manager — otwórz panel',
  },
  side_panel: {
    default_path: 'sidepanel.html',
  },
  background: {
    service_worker: 'src/background/index.ts',
    type: 'module',
  },
  content_scripts: [
    {
      matches: booking.contentScriptMatches,
      js: ['src/contentScript/index.ts'],
    },
  ],
  host_permissions: [...booking.hostPermissions, 'http://localhost:8787/*', 'http://127.0.0.1:8787/*'],
  permissions: ['storage', 'tabs', 'sidePanel'],
  content_security_policy: {
    extension_pages:
      [
        "script-src 'self'",
        "object-src 'self'",
        [
          "connect-src 'self'",
          'https://admin.booking.com',
          'https://secure-admin.booking.com',
          'https://www.booking.com',
          'https://*.booking.com',
          'http://localhost:8787',
          'http://127.0.0.1:8787',
          'ws://localhost:8787',
          'ws://127.0.0.1:8787',
        ].join(' '),
      ].join('; ') + ';',
  },
})
