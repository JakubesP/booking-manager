import type { SetBookingAvailabilityAction, SetBookingPriceAction } from '../../../types/actions'
import type { RuntimeRequest } from '../../../types/runtime'
import { RuntimeMessenger } from './runtimeMessenger'
import { executeSetBookingAvailability } from './actions/SetBookingAvailability'
import { executeListBookingAvailability } from './actions/ListBookingAvailability'
import { executeSetBookingPrice } from './actions/SetBookingPrice'

export class ContentScriptManager {
  public initialize(): void {
    this.setFocusWorkarounds()
    this.setupMessageListener()
    this.heartbeat()
  }

  private setupMessageListener(): void {
    chrome.runtime.onMessage.addListener((request: RuntimeRequest, _sender, sendResponse) => {
      ;(async () => {
        const action = request?.action
        if (!action) {
          sendResponse({ success: false, message: 'No action received' })
          return
        }

        try {
          if (action.type === 'ping_tab') {
            sendResponse({ success: true, message: 'Booking content script is alive' })
            return
          }

          if (action.type === 'list_booking_availability') {
            const result = await executeListBookingAvailability()
            RuntimeMessenger.sendActionReport(sendResponse, action, result)
            return
          }

          if (isSetBookingAvailabilityAction(action)) {
            const result = await executeSetBookingAvailability(action)
            RuntimeMessenger.sendActionReport(sendResponse, action, result)
            return
          }

          if (isSetBookingPriceAction(action)) {
            const result = await executeSetBookingPrice(action)
            RuntimeMessenger.sendActionReport(sendResponse, action, result)
            return
          }

          RuntimeMessenger.sendActionReport(sendResponse, action, {
            success: false,
            message: `Unsupported action: ${action.type}`,
          })
        } catch (error: any) {
          RuntimeMessenger.sendActionReport(sendResponse, action, {
            success: false,
            message: error?.message || String(error),
          })
        }
      })()

      return true
    })
  }

  private heartbeat(): void {
    setInterval(() => {
      RuntimeMessenger.consoleAndRuntimeMsg(
        window.location.href,
        'contentScriptLoaded',
        'contentScript:booking',
        'background',
      )
    }, 30000)
  }

  private setFocusWorkarounds(): void {
    Object.defineProperty(document, 'hidden', { value: false, writable: false, configurable: true })
    Object.defineProperty(document, 'visibilityState', { value: 'visible', writable: false, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    document.hasFocus = () => true
    window.focus = () => {}
    window.onblur = () => {}
  }
}

function isSetBookingAvailabilityAction(action: any): action is SetBookingAvailabilityAction {
  return (
    action?.type === 'set_booking_availability' &&
    typeof action?.calendar_url === 'string' &&
    typeof action?.check_in === 'string' &&
    typeof action?.check_out === 'string' &&
    typeof action?.available === 'boolean'
  )
}

function isSetBookingPriceAction(action: any): action is SetBookingPriceAction {
  return (
    action?.type === 'set_booking_price' &&
    typeof action?.rate_plan_id === 'string' &&
    typeof action?.check_in === 'string' &&
    typeof action?.check_out === 'string' &&
    typeof action?.price === 'number'
  )
}
