export type PlatformName = 'booking'

export interface BaseAction {
  type: string
  platform?: PlatformName
  action_timeout_ms?: number
  dry_run?: boolean
  [key: string]: any
}

export interface PingTabAction extends BaseAction {
  type: 'ping_tab'
}

export interface SetBookingAvailabilityAction extends BaseAction {
  type: 'set_booking_availability'
  platform?: 'booking'
  atlas_id?: string
  calendar_url: string
  hotel_id?: string
  room_id?: string
  check_in: string
  check_out: string
  available: boolean
}

export interface ListBookingAvailabilityAction extends BaseAction {
  type: 'list_booking_availability'
  platform?: 'booking'
}

export interface SetBookingPriceAction extends BaseAction {
  type: 'set_booking_price'
  platform?: 'booking'
  atlas_id?: string
  calendar_url: string
  hotel_id?: string
  room_id?: string
  rate_plan_id: string
  check_in: string
  check_out: string
  price: number
  currency?: string
}

export type Action =
  | PingTabAction
  | SetBookingAvailabilityAction
  | ListBookingAvailabilityAction
  | SetBookingPriceAction
  | BaseAction
