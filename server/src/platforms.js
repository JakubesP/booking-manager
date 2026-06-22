// Central registry of supported platforms and their capabilities.
// API routes, the OpenAPI spec, and the web UI are all organised per platform
// from this single source of truth. Adding a platform here surfaces it in the
// generic /api/platforms/:platform/* routes and the management UI.

import { buildBookingCalendarUrl } from './utils.js'

/**
 * @typedef {'list_availability' | 'set_availability' | 'set_price'} Capability
 */

export const PLATFORMS = {
  booking: {
    name: 'booking',
    label: 'Booking.com',
    capabilities: ['list_availability', 'set_availability', 'set_price'],
    // Action `type` values the extension content script understands.
    actions: {
      list: 'list_booking_availability',
      availability: 'set_booking_availability',
      price: 'set_booking_price',
    },
    // Per-platform helpers used by the route handlers.
    buildCalendarUrl: buildBookingCalendarUrl,
    currency: 'PLN',
  },
}

export function getPlatform(name) {
  const key = String(name || '')
    .trim()
    .toLowerCase()
  return PLATFORMS[key] || null
}

export function platformHasCapability(name, capability) {
  const platform = getPlatform(name)
  return Boolean(platform && platform.capabilities.includes(capability))
}

export function listPlatforms() {
  return Object.values(PLATFORMS).map((platform) => ({
    name: platform.name,
    label: platform.label,
    capabilities: platform.capabilities,
    actions: platform.actions,
    currency: platform.currency,
  }))
}
