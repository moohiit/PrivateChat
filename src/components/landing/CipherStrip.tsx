"use client";

import { useEffect, useState } from "react";
import { ArrowRight, Lock, Server, User } from "lucide-react";
import { useReducedMotion } from "motion/react";

/**
 * A small picture of the idea: what one person types, what the relay holds,
 * what the other person reads. The middle column is made-up characters, an
 * illustration only; the /demo page does this with the app's real encryption
 * code.
 */

const LINES = ["see you at 7?", "the door code is 4471", "running late, start without me"];
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
// What the server renders, and what shows until the browser takes over.
const STILL = "q7Zf0mT1x+Ua9Lr4/nB2VwKc8eYd";

function scramble(length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) {
    out += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  }
  return out;
}

export default function CipherStrip() {
  const reducedMotion = useReducedMotion();
  const [index, setIndex] = useState(0);
  const [cipher, setCipher] = useState(STILL);

  useEffect(() => {
    if (reducedMotion) return;
    // The middle column keeps changing; every few seconds the message does.
    const shuffle = setInterval(() => setCipher(scramble(STILL.length)), 90);
    const next = setInterval(() => setIndex((i) => (i + 1) % LINES.length), 3600);
    return () => {
      clearInterval(shuffle);
      clearInterval(next);
    };
  }, [reducedMotion]);

  const line = LINES[index];

  return (
    <div className="surface grid grid-cols-1 items-stretch gap-3 p-4 sm:grid-cols-[1fr_auto_1.15fr_auto_1fr] sm:gap-2 sm:p-5">
      <Column icon={<User className="h-3.5 w-3.5" />} label="you type">
        <span className="rounded-xl rounded-bl-sm bg-accent-fill px-3 py-1.5 text-sm font-medium text-accent-ink">
          {line}
        </span>
      </Column>
      <Arrow />
      <Column icon={<Server className="h-3.5 w-3.5" />} label="the server relays">
        <span className="identifier flex items-center gap-2 break-all text-xs text-muted">
          <Lock className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden />
          <span aria-hidden>{cipher}</span>
          <span className="sr-only">unreadable ciphertext</span>
        </span>
      </Column>
      <Arrow />
      <Column icon={<User className="h-3.5 w-3.5" />} label="they read">
        <span className="rounded-xl rounded-br-sm border border-border-strong bg-surface-strong px-3 py-1.5 text-sm">
          {line}
        </span>
      </Column>
    </div>
  );
}

function Column({
  icon,
  label,
  children,
}: {
  icon: React.ReactNode;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-[4.25rem] flex-col gap-2">
      <span className="identifier flex items-center gap-1.5 text-[0.68rem] uppercase tracking-[0.16em] text-faint">
        {icon}
        {label}
      </span>
      <div className="flex flex-1 items-center">{children}</div>
    </div>
  );
}

function Arrow() {
  return (
    <div className="hidden items-center px-1 text-faint sm:flex" aria-hidden>
      <ArrowRight className="h-4 w-4" />
    </div>
  );
}
