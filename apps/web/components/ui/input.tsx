import * as React from "react"

import { cn } from "~/lib/utils"

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "h-9 w-full min-w-0 rounded-md border border-hairline bg-inset px-3 py-1 text-sm text-ink",
        "transition-[border-color,background-color] duration-[120ms] ease-swift outline-none",
        "placeholder:text-ink-4",
        "hover:border-hairline-strong",
        "focus-visible:border-brand/60 focus-visible:outline-2 focus-visible:outline-brand focus-visible:outline-offset-2",
        "disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-45",
        "aria-invalid:border-danger aria-invalid:focus-visible:outline-danger",
        // Native number spinners are visual noise next to a hairline border.
        "[&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none",
        className
      )}
      {...props}
    />
  )
}

export { Input }
