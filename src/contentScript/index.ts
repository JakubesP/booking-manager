import { detectPlatformFromHostname } from '../platforms'
import { ContentScriptManager as BookingManager } from './platforms/booking/ContentScriptManager'

const platform = detectPlatformFromHostname(window.location.hostname)

if (platform?.name === 'booking') {
  new BookingManager().initialize()
}
