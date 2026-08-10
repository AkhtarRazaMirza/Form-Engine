import * as React from "react"

import { cn } from "~/lib/utils"

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-16 w-full rounded-md border border-hairline bg-inset px-3 py-2 text-sm text-ink",
        "transition-[border-color,background-color] duration-[120ms] ease-swift outline-none",
        "placeholder:text-ink-4",
        "hover:border-hairline-strong",
        "focus-visible:border-brand/60 focus-visible:outline-2 focus-visible:outline-brand focus-visible:outline-offset-2",
        "disabled:cursor-not-allowed disabled:opacity-45",
        "aria-invalid:border-danger aria-invalid:focus-visible:outline-danger",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
