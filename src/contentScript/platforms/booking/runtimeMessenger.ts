import type { ActionResult } from '../../../types/runtime'

export const RuntimeMessenger = {
  sendActionReport<T>(sendResponse: (response: ActionResult<T>) => void, _action: any, payload: ActionResult<T>) {
    try {
      sendResponse(payload)
    } catch (err) {
      console.warn('[booking-manager] sendActionReport failed', err)
    }
  },

  consoleAndRuntimeMsg(url: string, type: string, source: string, target: string) {
    try {
      chrome.runtime.sendMessage({ type, url, source, target })
    } catch (err) {
      console.debug('[booking-manager] background message failed', err)
    }
  },
}
