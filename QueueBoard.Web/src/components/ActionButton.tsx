import { forwardRef, type ButtonHTMLAttributes, type MouseEvent } from 'react'

interface ActionButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'disabled'> {
  /** Unavailable right now (e.g. a request is pending). */
  inactive: boolean
}

/**
 * A native button that stays focusable while unavailable: it is exposed as
 * disabled through aria-disabled and ignores activation, instead of using the
 * disabled attribute (which would drop keyboard focus to the page body while a
 * request is pending). Callers keep their own synchronous guards as well.
 */
export const ActionButton = forwardRef<HTMLButtonElement, ActionButtonProps>(
  function ActionButton({ inactive, onClick, ...rest }, ref) {
    const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
      if (inactive) {
        // Also blocks form submission when this is a submit button.
        event.preventDefault()
        return
      }
      onClick?.(event)
    }
    return (
      <button
        {...rest}
        ref={ref}
        aria-disabled={inactive ? true : undefined}
        onClick={handleClick}
      />
    )
  },
)
