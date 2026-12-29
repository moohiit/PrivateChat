"use client";

import type { ReactNode } from "react";

/**
 * A glass card with a soft light that follows the pointer. The position is
 * written to two CSS variables, so moving the mouse re-renders nothing.
 */
export default function SpotlightCard({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`spotlight surface relative overflow-hidden ${className}`}
      onPointerMove={(e) => {
        const box = e.currentTarget.getBoundingClientRect();
        e.currentTarget.style.setProperty("--spot-x", `${e.clientX - box.left}px`);
        e.currentTarget.style.setProperty("--spot-y", `${e.clientY - box.top}px`);
      }}
    >
      {children}
    </div>
  );
}
