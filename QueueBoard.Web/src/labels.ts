// Ukrainian display labels for values coming from the API.

/** Synthetic demo label for the first ticket of a session (UI-only, by number). */
export const DEMO_TICKET_NUMBER = 'B-001'
export const DEMO_TICKET_LABEL = 'CLienofBank1 (демо)'

export function serviceLabel(serviceType: string): string {
  switch (serviceType) {
    case 'Regular':
      return 'Звичайна операція'
    case 'Currency':
      return 'Валютна операція'
    default:
      return serviceType
  }
}

export function serviceShortLabel(serviceType: string): string {
  switch (serviceType) {
    case 'Regular':
      return 'Звичайна'
    case 'Currency':
      return 'Валютна'
    default:
      return serviceType
  }
}

export function serviceLetter(serviceType: string): string {
  switch (serviceType) {
    case 'Regular':
      return 'R'
    case 'Currency':
      return 'F'
    default:
      return serviceType.slice(0, 1).toUpperCase()
  }
}

export function capabilityLabel(serviceTypes: readonly string[]): string {
  const regular = serviceTypes.includes('Regular')
  const currency = serviceTypes.includes('Currency')
  if (regular && currency) return 'Звичайні + валютні'
  if (regular) return 'Лише звичайні'
  if (currency) return 'Лише валютні'
  return 'Немає послуг'
}

export function ticketStatusLabel(status: string): string {
  switch (status) {
    case 'Waiting':
      return 'Очікує'
    default:
      return status
  }
}

export function journalTicketLabel(ticketNumber: string): string {
  return ticketNumber === DEMO_TICKET_NUMBER
    ? `${ticketNumber} · ${DEMO_TICKET_LABEL}`
    : ticketNumber
}
