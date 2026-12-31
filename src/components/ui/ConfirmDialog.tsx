"use client";

import type { ReactElement, ReactNode } from "react";
import { AlertDialog } from "radix-ui";
import { TriangleAlert } from "lucide-react";

/**
 * A confirmation step in the app's own style, in place of the browser's
 * confirm() box. Built on Radix's AlertDialog, so focus moves into it, Escape
 * cancels, and screen readers announce it as an alert.
 *
 * `trigger` is the button that opens it; it is rendered as is. Without one,
 * pass `open` and `onOpenChange` (opened from a menu, for example).
 */
export default function ConfirmDialog({
  trigger,
  title,
  description,
  confirmLabel,
  onConfirm,
  danger = false,
  children,
  open,
  onOpenChange,
}: {
  trigger?: ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  danger?: boolean;
  children?: ReactNode;
}) {
  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      {trigger && <AlertDialog.Trigger asChild>{trigger}</AlertDialog.Trigger>}
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="dialog-overlay fixed inset-0 z-50 bg-black/65 backdrop-blur-sm" />
        <AlertDialog.Content className="dialog-content surface fixed left-1/2 top-1/2 z-50 w-[calc(100vw-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 bg-bg-elevated p-5 shadow-2xl">
          <div className="flex items-start gap-3">
            {danger && (
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-danger/15 text-danger">
                <TriangleAlert className="h-[1.1rem] w-[1.1rem]" aria-hidden />
              </span>
            )}
            <div className="flex min-w-0 flex-col gap-1.5">
              <AlertDialog.Title className="text-base font-semibold tracking-tight">
                {title}
              </AlertDialog.Title>
              <AlertDialog.Description className="text-sm leading-relaxed text-muted">
                {description}
              </AlertDialog.Description>
            </div>
          </div>
          {children}
          <div className="mt-5 flex justify-end gap-2">
            <AlertDialog.Cancel className="btn-ghost rounded-lg px-4 py-2 text-sm font-medium">
              Cancel
            </AlertDialog.Cancel>
            <AlertDialog.Action
              onClick={onConfirm}
              className={
                danger
                  ? "rounded-lg bg-danger px-4 py-2 text-sm font-semibold text-danger-ink transition-opacity hover:opacity-90"
                  : "btn-accent rounded-lg px-4 py-2 text-sm font-semibold"
              }
            >
              {confirmLabel}
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
