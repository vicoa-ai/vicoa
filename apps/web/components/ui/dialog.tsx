"use client"

import * as React from "react"
import { createPortal } from "react-dom"
import { cn } from "@/lib/utils"
import { dialogKeyAction, ENTER_OWNER_SELECTOR } from "@/lib/dialog-keys"

interface DialogProps {
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** Focus the first text field on open. Turn off for a dialog that is mainly
      for reading. */
  focusField?: boolean
  children: React.ReactNode
}

const TEXT_FIELD_SELECTOR = [
  "input:not([type])",
  ...["text", "search", "email", "url", "tel", "password", "number"].map((type) => `input[type="${type}"]`),
  "textarea",
  '[contenteditable="true"]',
]
  .map((field) => `${field}:not(:disabled, [readonly])`)
  .join(", ")

/** Open dialogs, oldest first: only the last one answers the keyboard. */
const openDialogs: object[] = []

const Dialog = ({ open, onOpenChange, focusField = true, children }: DialogProps) => {
  const layerRef = React.useRef<HTMLDivElement>(null)
  const onOpenChangeRef = React.useRef(onOpenChange)
  onOpenChangeRef.current = onOpenChange

  // Enter presses the button marked `data-dialog-confirm`, Escape closes (see
  // lib/dialog-keys.ts for when each applies). A key sent to the page behind
  // (focus left on the opener or the chat box) is caught on the way down, so
  // the page never sees it; a key inside the dialog is read on the way back
  // up, after its own fields had their turn (the mention panel's Escape, a
  // text field's Enter). Only the newest open dialog answers.
  React.useEffect(() => {
    if (!open) return
    const token = {}
    openDialogs.push(token)
    const handle = (e: KeyboardEvent, inside: boolean) => {
      const layer = layerRef.current
      if (!layer || openDialogs[openDialogs.length - 1] !== token) return
      const target = e.target instanceof Element ? e.target : null
      if ((!!target && layer.contains(target)) !== inside) return
      const action = dialogKeyAction({
        key: e.key,
        repeat: e.repeat,
        composing: e.isComposing || e.keyCode === 229,
        modified: e.shiftKey || e.altKey || e.ctrlKey || e.metaKey,
        inside,
        handled: e.defaultPrevented,
        ownsEnter: !!target?.closest(ENTER_OWNER_SELECTOR),
        // A Radix menu, select or popover owns its own Escape and Enter.
        popperOpen: !!document.querySelector("[data-radix-popper-content-wrapper]"),
      })
      if (action === "pass") return
      if (!inside) e.stopPropagation()
      if (action === "cancel") {
        e.preventDefault()
        onOpenChangeRef.current?.(false)
        return
      }
      if (action === "confirm") {
        const button = layer.querySelector<HTMLButtonElement>("[data-dialog-confirm]")
        if (button && !button.disabled) {
          e.preventDefault()
          button.click()
          return
        }
      }
      if (!inside) e.preventDefault()
    }
    const onWayDown = (e: KeyboardEvent) => handle(e, false)
    const onWayUp = (e: KeyboardEvent) => handle(e, true)
    window.addEventListener("keydown", onWayDown, true)
    document.addEventListener("keydown", onWayUp)
    return () => {
      window.removeEventListener("keydown", onWayDown, true)
      document.removeEventListener("keydown", onWayUp)
      const index = openDialogs.indexOf(token)
      if (index >= 0) openDialogs.splice(index, 1)
    }
  }, [open])

  // Next frame: a Radix menu runs the chosen item while it still traps the
  // focus, and would take it back.
  React.useEffect(() => {
    if (!open || !focusField) return
    const frame = requestAnimationFrame(() => {
      const layer = layerRef.current
      if (!layer || layer.contains(document.activeElement)) return
      layer.querySelector<HTMLElement>(TEXT_FIELD_SELECTOR)?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [open, focusField])

  if (!open) return null

  const layer = (
    <div ref={layerRef} className="fixed inset-0 z-50">
      <div
        className="fixed inset-0 bg-background/80 backdrop-blur-sm"
        onClick={() => onOpenChange?.(false)}
      />
      {children}
    </div>
  )
  // `position: fixed` is laid out against the nearest *transformed* ancestor,
  // not the viewport. The web sidebar slides in with a CSS transform, so a
  // dialog rendered from inside it (rename / delete session / delete worktree)
  // was centred in — and clipped to — the sidebar. Render into <body> so a
  // modal is viewport-centred no matter where it is mounted from. React
  // context and synthetic-event bubbling follow the React tree, not the DOM,
  // so callers see no difference.
  return typeof document === "undefined" ? layer : createPortal(layer, document.body)
}

const DialogContent = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, children, ...props }, ref) => (
  <div
    ref={ref}
    role="dialog"
    aria-modal="true"
    className={cn(
      "fixed left-[50%] top-[50%] z-50 grid w-full max-w-lg translate-x-[-50%] translate-y-[-50%] gap-4 border bg-background p-6 shadow-lg duration-200 sm:rounded-lg",
      className
    )}
    onClick={(e) => e.stopPropagation()}
    {...props}
  >
    {children}
  </div>
))
DialogContent.displayName = "DialogContent"

const DialogHeader = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      "flex flex-col space-y-1.5 text-center sm:text-left",
      className
    )}
    {...props}
  />
)
DialogHeader.displayName = "DialogHeader"

const DialogFooter = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      "flex flex-col-reverse sm:flex-row sm:justify-end sm:space-x-2",
      className
    )}
    {...props}
  />
)
DialogFooter.displayName = "DialogFooter"

const DialogTitle = React.forwardRef<
  HTMLHeadingElement,
  React.HTMLAttributes<HTMLHeadingElement>
>(({ className, ...props }, ref) => (
  <h2
    ref={ref}
    className={cn(
      "text-lg font-semibold leading-none tracking-tight",
      className
    )}
    {...props}
  />
))
DialogTitle.displayName = "DialogTitle"

const DialogDescription = React.forwardRef<
  HTMLParagraphElement,
  React.HTMLAttributes<HTMLParagraphElement>
>(({ className, ...props }, ref) => (
  <p
    ref={ref}
    className={cn("text-sm text-muted-foreground", className)}
    {...props}
  />
))
DialogDescription.displayName = "DialogDescription"

export {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
}