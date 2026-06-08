import type { PlatformName } from '../../types/actions'
import { TabController } from './TabController'
import { WebSocketControlBridge } from './WebSocketControlBridge'

export class BackgroundController {
  private tabController: TabController
  private wsBridge: WebSocketControlBridge

  private actionQueues: Map<string, Promise<void>> = new Map()

  constructor() {
    this.tabController = new TabController()
    this.wsBridge = new WebSocketControlBridge(async (action) => this.executeAction(action))
  }

  public async initialize(): Promise<void> {
    chrome.runtime.onInstalled.addListener(() => {
      void chrome.storage.local.set({
        extensionData: {
          id: chrome.runtime.id,
          version: chrome.runtime.getManifest().version,
          installTime: new Date().toISOString(),
        },
      })
    })

    chrome.runtime.onStartup.addListener(() => {
      void chrome.storage.local.set({
        extensionData: {
          id: chrome.runtime.id,
          version: chrome.runtime.getManifest().version,
          installTime: new Date().toISOString(),
        },
      })
    })

    chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
      void this.handleRuntimeMessage(request, sendResponse)
      return true
    })

    // Clicking the toolbar icon opens the side panel next to the active tab.
    chrome.sidePanel
      ?.setPanelBehavior({ openPanelOnActionClick: true })
      .catch((error) => console.warn('[booking-manager] setPanelBehavior failed', error))

    console.log('[booking-manager] background initialized')
    this.wsBridge.start()
  }

  private async handleRuntimeMessage(request: any, sendResponse: (response: any) => void): Promise<void> {
    if (request?.type === 'contentScriptLoaded') {
      sendResponse({ ok: true })
      return
    }

    if (request?.origin !== 'popup' || !request?.action) {
      sendResponse({ ok: false, message: 'No popup action received' })
      return
    }

    try {
      const result = await this.executeAction(request.action)
      sendResponse({ ok: true, result })
    } catch (error: any) {
      sendResponse({ ok: false, error: error?.message || String(error) })
    }
  }

  private async executeAction(action: any): Promise<any> {
    const platform: PlatformName = (action?.platform || 'booking') as PlatformName
    return await this.enqueue(platform, () =>
      this.tabController.sendAction(action, { platform, openIfMissing: true }),
    )
  }

  private enqueue<T>(platform: string, task: () => Promise<T>): Promise<T> {
    let release!: (value: T | PromiseLike<T>) => void
    let fail!: (reason?: any) => void

    const resultPromise = new Promise<T>((resolve, reject) => {
      release = resolve
      fail = reject
    })

    const prev = this.actionQueues.get(platform) || Promise.resolve()
    const chained = prev
      .catch(() => undefined)
      .then(async () => {
        try {
          release(await task())
        } catch (error) {
          fail(error)
        }
      })

    this.actionQueues.set(platform, chained)
    void chained.finally(() => {
      if (this.actionQueues.get(platform) === chained) {
        this.actionQueues.delete(platform)
      }
    })

    return resultPromise
  }
}
