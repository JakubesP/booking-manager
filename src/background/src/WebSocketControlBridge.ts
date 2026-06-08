type ExecuteActionFn = (action: any) => Promise<any>

type IncomingWsMessage =
  | { type: 'ping'; ts?: number }
  | { type: 'execute_action'; request_id: string; action: any }
  | { type: string; [key: string]: any }

const ENV_WS_SERVER_URL = String(import.meta.env.VITE_WS_CONTROL_SERVER_URL || '').trim()
const DEFAULT_WS_SERVER_URL = ENV_WS_SERVER_URL || 'ws://127.0.0.1:8787/ws'

export class WebSocketControlBridge {
  private ws: WebSocket | null = null
  private reconnectTimer: number | null = null
  private reconnectAttempts = 0
  private readonly executeAction: ExecuteActionFn

  constructor(executeAction: ExecuteActionFn) {
    this.executeAction = executeAction
  }

  public start() {
    void this.updateState({ status: 'starting', lastError: null })

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local') return
      const relevantKeys = ['wsControlEnabled', 'wsControlServerUrl', 'wsControlClientId']
      const hasRelevantChange = relevantKeys.some((key) => Object.prototype.hasOwnProperty.call(changes, key))
      if (!hasRelevantChange) return
      void this.reconnectNow()
    })

    void this.connect()
  }

  private async reconnectNow() {
    this.clearReconnectTimer()
    this.closeSocket()
    this.reconnectAttempts = 0
    await this.connect()
  }

  private async connect() {
    const cfg = await this.readConfig()
    await this.updateState({
      enabled: cfg.enabled,
      serverUrl: cfg.serverUrl,
      status: 'connecting',
      lastError: null,
    })

    if (!cfg.enabled || !cfg.serverUrl) {
      this.closeSocket()
      await this.updateState({
        status: 'disabled',
        lastError: !cfg.enabled ? 'Remote control is disabled.' : 'WebSocket server URL is empty.',
      })
      return
    }

    const clientId = cfg.clientId || this.generateClientId()
    if (!cfg.clientId) {
      await chrome.storage.local.set({ wsControlClientId: clientId })
    }
    await this.updateState({ clientId })

    const wsUrl = this.buildWsUrl(cfg.serverUrl, clientId)

    try {
      const ws = new WebSocket(wsUrl)
      this.ws = ws

      ws.onopen = () => {
        void this.updateState({
          status: 'connected',
          reconnectAttempts: 0,
          lastError: null,
          lastConnectedAt: new Date().toISOString(),
        })

        this.reconnectAttempts = 0
        this.send({
          type: 'hello',
          client_id: clientId,
          extension_id: chrome.runtime.id,
          extension_version: chrome.runtime.getManifest().version,
          ts: Date.now(),
        })
      }

      ws.onmessage = (event) => {
        void this.handleMessage(String(event.data || ''))
      }

      ws.onclose = (event) => {
        this.ws = null
        void this.updateState({
          status: 'disconnected',
          closeCode: event?.code ?? null,
          closeReason: event?.reason ? String(event.reason) : '',
          lastError: event?.reason ? String(event.reason) : 'WebSocket closed',
        })
        void this.scheduleReconnect()
      }

      ws.onerror = () => {
        void this.updateState({
          status: 'error',
          lastError: 'WebSocket error',
        })
      }
    } catch (error: any) {
      await this.updateState({
        status: 'error',
        lastError: error?.message || 'Could not open WebSocket',
      })
      await this.scheduleReconnect()
    }
  }

  private async handleMessage(raw: string) {
    let message: IncomingWsMessage
    try {
      message = JSON.parse(raw)
    } catch {
      return
    }

    if (message.type === 'ping') {
      this.send({ type: 'pong', ts: Date.now() })
      return
    }

    if (message.type !== 'execute_action') return

    const requestId = String(message.request_id || '').trim()
    if (!requestId || !message.action || typeof message.action !== 'object') {
      this.send({
        type: 'action_result',
        request_id: requestId || 'unknown',
        ok: false,
        error: 'Invalid execute_action payload',
      })
      return
    }

    try {
      const result = await this.executeAction(message.action)
      this.send({
        type: 'action_result',
        request_id: requestId,
        ok: true,
        result,
      })
    } catch (error: any) {
      this.send({
        type: 'action_result',
        request_id: requestId,
        ok: false,
        error: error?.message || 'Unknown action execution error',
      })
    }
  }

  private send(payload: any) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return
    try {
      this.ws.send(JSON.stringify(payload))
    } catch {
      // no-op
    }
  }

  private async scheduleReconnect() {
    const cfg = await this.readConfig()
    if (!cfg.enabled || !cfg.serverUrl) return

    this.clearReconnectTimer()
    this.reconnectAttempts += 1

    const delay = Math.min(30000, 1000 * Math.pow(2, Math.min(this.reconnectAttempts, 5)))
    await this.updateState({
      status: 'reconnecting',
      reconnectAttempts: this.reconnectAttempts,
      reconnectDelayMs: delay,
    })

    this.reconnectTimer = self.setTimeout(() => {
      void this.connect()
    }, delay) as unknown as number
  }

  private clearReconnectTimer() {
    if (this.reconnectTimer != null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  private closeSocket() {
    if (!this.ws) return
    try {
      this.ws.close()
    } catch {
      // no-op
    }
    this.ws = null
  }

  private async readConfig(): Promise<{ enabled: boolean; serverUrl: string; clientId: string }> {
    const raw = await chrome.storage.local.get(['wsControlEnabled', 'wsControlServerUrl', 'wsControlClientId'])

    return {
      // Safety: remote control (server-driven actions) is OFF unless explicitly
      // enabled. The extension works standalone from the side panel UI; it never
      // connects to a server or executes external actions until the user opts in
      // by setting wsControlEnabled=true in chrome.storage.local.
      enabled: raw.wsControlEnabled === true,
      serverUrl: String(ENV_WS_SERVER_URL || raw.wsControlServerUrl || DEFAULT_WS_SERVER_URL).trim(),
      clientId: String(raw.wsControlClientId || '').trim(),
    }
  }

  private async updateState(patch: Record<string, any>) {
    const current = (await chrome.storage.local.get(['wsControlState'])).wsControlState || {}
    const next = {
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
    }
    await chrome.storage.local.set({ wsControlState: next })
  }

  private buildWsUrl(serverUrl: string, clientId: string): string {
    const raw = String(serverUrl || '').trim()
    let normalized = raw

    if (raw.startsWith('https://')) {
      normalized = `wss://${raw.slice('https://'.length)}`
    } else if (raw.startsWith('http://')) {
      normalized = `ws://${raw.slice('http://'.length)}`
    } else if (!raw.startsWith('ws://') && !raw.startsWith('wss://')) {
      normalized = `ws://${raw}`
    }

    const url = new URL(normalized)
    url.searchParams.set('clientId', clientId)
    url.searchParams.set('source', 'booking-manager-extension')
    return url.toString()
  }

  private generateClientId(): string {
    const arr = new Uint8Array(16)
    crypto.getRandomValues(arr)
    return Array.from(arr)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
  }
}
