// Display formatting only. No business rules live here.

/** Seconds -> "m:ss" (440 -> "7:20"). Never decimal minutes. */
export function formatClock(totalSeconds: number): string {
  const rounded = Math.round(totalSeconds)
  const sign = rounded < 0 ? '−' : ''
  const abs = Math.abs(rounded)
  const minutes = Math.floor(abs / 60)
  const seconds = abs % 60
  return `${sign}${minutes}:${String(seconds).padStart(2, '0')}`
}

/** Whole minutes -> "m:ss" (11 -> "11:00"). */
export function formatMinutesClock(minutes: number): string {
  return formatClock(minutes * 60)
}

export function formatNullableSeconds(seconds: number | null): string {
  return seconds === null ? '—' : formatClock(seconds)
}

export function formatNullableMinutes(minutes: number | null): string {
  return minutes === null ? '—' : formatMinutesClock(minutes)
}

/** Positive duration in words: 10 -> "10 сек", 180 -> "3 хв", 70 -> "1 хв 10 сек". */
export function describeDuration(totalSeconds: number): string {
  const abs = Math.abs(Math.round(totalSeconds))
  const minutes = Math.floor(abs / 60)
  const seconds = abs % 60
  if (minutes === 0) return `${seconds} сек`
  if (seconds === 0) return `${minutes} хв`
  return `${minutes} хв ${seconds} сек`
}

export const formatWindow = (windowId: string): string => `№ ${windowId}`

export const formatMinutes = (minutes: number): string => `${minutes} хв`
