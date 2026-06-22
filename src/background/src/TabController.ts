import type { PlatformName } from '../../types/actions'
import { PLATFORMS } from '../../platforms'

export interface SendActionOptions {
  platform: PlatformName
  openIfMissing?: boolean
}

const TAB_READY_TIMEOUT_MS = 35000
const SEND_RETRY_COUNT = 8
const SEND_RETRY_DELAY_MS = 750

export class TabController {
  public async sendAction(action: any, options: SendActionOptions): Promise<any> {
    const platform = PLATFORMS[options.platform]
    if (!platform) {
      throw new Error(`Unknown platform: ${options.platform}`)
    }

    // no_navigate: act on the already-open Booking tab as-is (don't navigate or
    // open a new tab). Used by "load grid from the currently open page".
    const noNavigate = action?.no_navigate === true
    const targetUrl = this.resolveTargetUrl(action, platform.hostDashboardUrl)

    let tab = await this.findPlatformTab(platform.domains)
    if (!tab && !noNavigate && options.openIfMissing) {
      tab = await this.createTab(targetUrl)
    }

    if (!tab || tab.id == null) {
      throw new Error(
        noNavigate
          ? 'Brak otwartej karty Booking — otwórz kalendarz dostępności i spróbuj ponownie.'
          : `No open tab found for ${platform.label}`,
      )
    }
    const tabId = tab.id

    if (!noNavigate && targetUrl && !this.urlsMatch(tab.url, targetUrl)) {
      tab = await this.updateTab(tabId, targetUrl)
    }

    const targetTabId = tab?.id
    if (targetTabId == null) {
      throw new Error('Target tab has no id')
    }

    await this.waitForTabComplete(targetTabId, TAB_READY_TIMEOUT_MS)

    return await this.sendMessageWithRetry(targetTabId, { action, origin: 'background' })
  }

  public async findPlatformTab(domains: string[]): Promise<chrome.tabs.Tab | null> {
    const tabs = await this.queryTabs()
    const match = tabs.find((tab) => {
      if (!tab.url) return false
      try {
        const url = new URL(tab.url)
        const host = url.hostname.toLowerCase().replace(/^www\./, '')
        return domains.some((domain) => host === domain || host.endsWith(`.${domain}`))
      } catch {
        return false
      }
    })
    return match || null
  }

  private resolveTargetUrl(action: any, fallback: string): string {
    const fromAction = String(action?.calendar_url || action?.url || '').trim()
    if (fromAction) return fromAction
    return fallback
  }

  private urlsMatch(a?: string, b?: string): boolean {
    if (!a || !b) return false
    try {
      const aa = new URL(a)
      const bb = new URL(b)
      return aa.origin === bb.origin && aa.pathname === bb.pathname && aa.search === bb.search
    } catch {
      return a === b
    }
  }

  private async sendMessageWithRetry(tabId: number, message: any): Promise<any> {
    let lastError: Error | null = null

    for (let i = 0; i < SEND_RETRY_COUNT; i += 1) {
      try {
        return await this.sendMessage(tabId, message)
      } catch (error: any) {
        lastError = error instanceof Error ? error : new Error(String(error))
        await this.sleep(SEND_RETRY_DELAY_MS)
      }
    }

    throw new Error(lastError?.message || 'Failed to send message to content script')
  }

  private async sendMessage(tabId: number, message: any): Promise<any> {
    return await new Promise((resolve, reject) => {
      chrome.tabs.sendMessage(tabId, message, (response) => {
        const lastError = chrome.runtime.lastError
        if (lastError) {
          reject(new Error(lastError.message || 'chrome.tabs.sendMessage failed'))
          return
        }
        resolve(response)
      })
    })
  }

  private async queryTabs(): Promise<chrome.tabs.Tab[]> {
    return await new Promise((resolve) => {
      chrome.tabs.query({}, (tabs) => resolve(Array.isArray(tabs) ? tabs : []))
    })
  }

  private async createTab(url: string): Promise<chrome.tabs.Tab> {
    return await new Promise((resolve, reject) => {
      chrome.tabs.create({ url, active: false }, (tab) => {
        const lastError = chrome.runtime.lastError
        if (lastError || !tab) {
          reject(new Error(lastError?.message || 'Failed to create tab'))
          return
        }
        resolve(tab)
      })
    })
  }

  private async updateTab(tabId: number, url: string): Promise<chrome.tabs.Tab> {
    return await new Promise((resolve, reject) => {
      chrome.tabs.update(tabId, { url, active: false }, (tab) => {
        const lastError = chrome.runtime.lastError
        if (lastError || !tab) {
          reject(new Error(lastError?.message || 'Failed to update tab URL'))
          return
        }
        resolve(tab)
      })
    })
  }

  private async waitForTabComplete(tabId: number, timeoutMs: number): Promise<void> {
    const tab = await this.getTab(tabId)
    if (tab?.status === 'complete') return

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        chrome.tabs.onUpdated.removeListener(onUpdated)
        reject(new Error(`Tab did not finish loading within ${timeoutMs} ms`))
      }, timeoutMs)

      const onUpdated = (updatedTabId: number, changeInfo: chrome.tabs.TabChangeInfo) => {
        if (updatedTabId !== tabId) return
        if (changeInfo.status !== 'complete') return
        clearTimeout(timeout)
        chrome.tabs.onUpdated.removeListener(onUpdated)
        resolve()
      }

      chrome.tabs.onUpdated.addListener(onUpdated)
    })
  }

  private async getTab(tabId: number): Promise<chrome.tabs.Tab | null> {
    return await new Promise((resolve) => {
      chrome.tabs.get(tabId, (tab) => {
        if (chrome.runtime.lastError || !tab) {
          resolve(null)
          return
        }
        resolve(tab)
      })
    })
  }

  private async sleep(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms))
  }
}
