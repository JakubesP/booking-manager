export type PlatformCapability = 'list_availability' | 'set_availability' | 'set_price'

export interface PlatformConfig {
  name: string
  label: string
  capabilities: PlatformCapability[]
  domains: string[]
  contentScriptMatches: string[]
  hostPermissions: string[]
  hostDashboardUrl: string
  wsSourceName: string
}

export const PLATFORMS: Record<'booking', PlatformConfig> = {
  booking: {
    name: 'booking',
    label: 'Booking.com',
    capabilities: ['list_availability', 'set_availability', 'set_price'],
    domains: ['booking.com', 'admin.booking.com', 'secure-admin.booking.com'],
    contentScriptMatches: [
      'https://admin.booking.com/*',
      'https://secure-admin.booking.com/*',
      'https://www.booking.com/*',
      'https://*.booking.com/*',
    ],
    hostPermissions: [
      'https://admin.booking.com/*',
      'https://secure-admin.booking.com/*',
      'https://www.booking.com/*',
      'https://*.booking.com/*',
    ],
    hostDashboardUrl: 'https://admin.booking.com/hotel/hoteladmin/extranet_ng/manage/home.html',
    wsSourceName: 'booking-manager-booking',
  },
}

export function detectPlatformFromHostname(hostname: string): PlatformConfig | null {
  const h = hostname.toLowerCase().replace(/^www\./, '')
  for (const platform of Object.values(PLATFORMS)) {
    for (const domain of platform.domains) {
      if (h === domain || h.endsWith(`.${domain}`)) {
        return platform
      }
    }
  }
  return null
}
