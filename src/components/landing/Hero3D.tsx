"use client";

import { Component, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import dynamic from "next/dynamic";
import { useReducedMotion } from "motion/react";

/**
 * Loads the 3D scene only in the browser, only when the browser can draw it,
 * and stops it animating while it is scrolled out of view. Everything else
 * (no WebGL, the scene failing, the code still downloading) shows the flat
 * picture below instead.
 */

const HeroScene = dynamic(() => import("./HeroScene"), {
  ssr: false,
  loading: () => <HeroStill />,
});

let webglSupport: boolean | null = null;
function detectWebGL(): boolean {
  if (webglSupport !== null) return webglSupport;
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
    webglSupport = !!gl;
    // Hand the test context back straight away; browsers cap how many exist.
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    webglSupport = false;
  }
  return webglSupport;
}
const noSubscription = () => () => {};

/** The same idea as the scene, drawn flat: a sealed core and two orbits. */
function HeroStill() {
  return (
    <div className="absolute inset-0 grid place-items-center" aria-hidden>
      <svg viewBox="0 0 400 400" className="h-[86%] w-[86%]" fill="none">
        <defs>
          <radialGradient id="hero-core" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#b6ff3c" stopOpacity="0.9" />
            <stop offset="100%" stopColor="#b6ff3c" stopOpacity="0" />
          </radialGradient>
        </defs>
        <circle cx="200" cy="200" r="70" fill="url(#hero-core)" opacity="0.5" />
        <polygon
          points="200,128 262,164 262,236 200,272 138,236 138,164"
          stroke="#b6ff3c"
          strokeOpacity="0.6"
          strokeWidth="1.2"
        />
        <polygon
          points="200,128 262,236 138,236"
          stroke="#b6ff3c"
          strokeOpacity="0.3"
          strokeWidth="1"
        />
        <polygon
          points="200,272 262,164 138,164"
          stroke="#b6ff3c"
          strokeOpacity="0.3"
          strokeWidth="1"
        />
        <circle cx="200" cy="200" r="9" fill="#b6ff3c" />
        <ellipse cx="200" cy="200" rx="170" ry="62" stroke="#b6ff3c" strokeOpacity="0.18" transform="rotate(-18 200 200)" />
        <ellipse cx="200" cy="200" rx="170" ry="62" stroke="#6ee7ff" strokeOpacity="0.18" transform="rotate(22 200 200)" />
        <circle cx="42" cy="252" r="6" fill="#b6ff3c" />
        <circle cx="356" cy="262" r="6" fill="#6ee7ff" />
      </svg>
    </div>
  );
}

class SceneBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <HeroStill /> : this.props.children;
  }
}

export default function Hero3D({ className = "" }: { className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(true);
  const reducedMotion = useReducedMotion();
  // null on the server and for the first paint, then the real answer.
  const webgl = useSyncExternalStore(noSubscription, detectWebGL, () => null);

  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => setInView(entry.isIntersecting),
      { rootMargin: "80px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={box} className={`relative ${className}`} aria-hidden>
      {/* A soft pool of light behind the scene, so it sits on the page. */}
      <div className="pointer-events-none absolute inset-[12%] rounded-full bg-accent/10 blur-3xl" />
      {webgl ? (
        <SceneBoundary>
          <HeroScene animate={inView && !reducedMotion} />
        </SceneBoundary>
      ) : (
        <HeroStill />
      )}
    </div>
  );
}
