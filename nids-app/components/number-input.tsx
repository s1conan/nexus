"use client"

import React, { useState } from "react"
import {
  NumericFormat,
  type NumericFormatProps,
} from "react-number-format"
import { cn } from "@/lib/utils"

interface NumberInputProps extends Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  "onChange"
> {
  value: number
  onChange?: (value: number) => void
  badge?: React.ReactNode
  badgePosition?: "left" | "right"
  leftBadge?: React.ReactNode
  rightBadge?: React.ReactNode
  badgeClassName?: string
  containerClassName?: string
}

// Inputs always use English (en-US) formatting: "." is the decimal separator
// and "," is the thousand separator. Static display (labels, tables) keeps
// using the Indonesian format via SITE_CONFIG.numberLocale elsewhere.
//
// Formatting is delegated to react-number-format, which tracks the actual
// edit range (changeMeta) and caret position instead of re-interpreting the
// already-formatted string. That avoids the classic "is this comma a group
// separator or a typed decimal?" ambiguity when editing grouped numbers.
const THOUSAND_SEPARATOR = ","
const DECIMAL_SEPARATOR = "."
// Typing "," is still accepted as a decimal keystroke (ID keyboards) even
// though it is also the auto-inserted group separator; the library resolves
// the two from the edit range.
const ALLOWED_DECIMAL_SEPARATORS = [",", DECIMAL_SEPARATOR]

export function NumberInput({
  value,
  onChange,
  badge,
  badgePosition = "right",
  leftBadge,
  rightBadge,
  badgeClassName,
  containerClassName,
  className,
  ...props
}: NumberInputProps) {
  // Whether zero should render as empty (initial state or after user clears the field)
  const [zeroAsEmpty, setZeroAsEmpty] = useState(true)

  // Backward compatibility for badge prop
  const effectiveLeftBadge =
    leftBadge || (badge && badgePosition === "left" ? badge : null)
  const effectiveRightBadge =
    rightBadge || (badge && badgePosition === "right" ? badge : null)

  const displayValue = zeroAsEmpty && value === 0 ? "" : value

  const handleValueChange: NonNullable<
    NumericFormatProps["onValueChange"]
  > = (values, sourceInfo) => {
    // Ignore changes caused by our own value prop syncing back in; only react
    // to real user input to avoid echoing onChange back at the parent.
    if (sourceInfo.source !== "event") return

    const next = values.floatValue

    // Field cleared by the user. Use the formatted value: a lone "-" has an
    // empty numeric value but must keep rendering as a partial negative.
    if (values.formattedValue === "") {
      setZeroAsEmpty(true)
      onChange?.(0)
      return
    }

    // Partial input such as "-" or "." has no numeric value yet. Keep it
    // visible and wait for the user to finish typing instead of resetting
    // the field (which would swallow the sign / decimal keystroke).
    if (next === undefined || Number.isNaN(next)) return

    setZeroAsEmpty(false)
    onChange?.(next)
  }

  return (
    <div
      className={cn(
        "flex h-9 w-full items-center overflow-hidden rounded-md border border-input bg-transparent shadow-sm transition-colors focus-within:ring-1 focus-within:ring-ring dark:bg-input/30",
        props.disabled && "cursor-not-allowed opacity-60",
        containerClassName
      )}
    >
      {effectiveLeftBadge && (
        <div
          className={cn(
            "pointer-events-none flex h-full shrink-0 items-center rounded-l-md border-r border-input bg-muted/60 px-3 text-xs font-bold whitespace-nowrap text-muted-foreground select-none",
            badgeClassName
          )}
        >
          {effectiveLeftBadge}
        </div>
      )}
      <NumericFormat
        {...(props as NumericFormatProps)}
        value={displayValue}
        thousandSeparator={THOUSAND_SEPARATOR}
        decimalSeparator={DECIMAL_SEPARATOR}
        allowedDecimalSeparators={ALLOWED_DECIMAL_SEPARATORS}
        onValueChange={handleValueChange}
        type="text"
        inputMode="decimal"
        disabled={props.disabled}
        className={cn(
          "min-w-0 flex-1 bg-transparent px-3 py-1 text-right font-mono text-sm outline-none placeholder:text-muted-foreground/40 disabled:cursor-not-allowed",
          className
        )}
      />
      {effectiveRightBadge && (
        <div
          className={cn(
            "pointer-events-none flex h-full shrink-0 items-center rounded-r-md border-l border-input bg-muted/60 px-3 text-xs font-bold whitespace-nowrap text-muted-foreground select-none",
            badgeClassName
          )}
        >
          {effectiveRightBadge}
        </div>
      )}
    </div>
  )
}
