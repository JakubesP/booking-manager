import type { Action } from './actions'

export interface RuntimeRequest {
  action?: Action
  origin?: 'popup' | 'background' | 'ws'
  [key: string]: any
}

export interface ActionResult<T = any> {
  success: boolean
  message?: string
  data?: T
  diagnostics?: Record<string, any>
}
