"use client";

import type { ReactNode } from "react";
import { motion } from "motion/react";

/**
 * Fades its children up into place the first time they scroll into view.
 * The page sets `reducedMotion="user"` (LandingMotion), so people who asked
 * their system for less motion get the content with no movement.
 */
export default function Reveal({
  children,
  delay = 0,
  className,
  as = "div",
}: {
  children: ReactNode;
  delay?: number;
  className?: string;
  as?: "div" | "li" | "section";
}) {
  const Tag = motion[as];
  return (
    <Tag
      className={className}
      initial={{ opacity: 0, y: 18 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "-60px" }}
      transition={{ duration: 0.55, delay, ease: [0.22, 1, 0.36, 1] }}
    >
      {children}
    </Tag>
  );
}
