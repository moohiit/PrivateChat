"use client";

import type { ReactNode } from "react";
import { MotionConfig } from "motion/react";

/** Makes every animation on the landing page follow the system's reduced-motion setting. */
export default function LandingMotion({ children }: { children: ReactNode }) {
  return <MotionConfig reducedMotion="user">{children}</MotionConfig>;
}
