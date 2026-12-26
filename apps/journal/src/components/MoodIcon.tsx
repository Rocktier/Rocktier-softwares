import type { ReactNode } from "react";
import type { MoodKey } from "../types";

const MOOD_KEYS: readonly MoodKey[] = ["happy", "neutral", "sad", "angry", "tired", "custom"];

export function normalizeMood(mood: string | null | undefined): MoodKey {
  return (MOOD_KEYS as readonly string[]).includes(mood ?? "") ? (mood as MoodKey) : "custom";
}

const FACES: Record<MoodKey, ReactNode> = {
  happy: (
    <>
      <circle cx="9" cy="10" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="15" cy="10" r="0.9" fill="currentColor" stroke="none" />
      <path d="M8 14.2c1.1 1.5 2.4 2.2 4 2.2s2.9-.7 4-2.2" />
    </>
  ),
  neutral: (
    <>
      <circle cx="9" cy="10" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="15" cy="10" r="0.9" fill="currentColor" stroke="none" />
      <path d="M8.6 15h6.8" />
    </>
  ),
  sad: (
    <>
      <circle cx="9" cy="10" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="15" cy="10" r="0.9" fill="currentColor" stroke="none" />
      <path d="M8 15.8c1.1-1.5 2.4-2.2 4-2.2s2.9.7 4 2.2" />
    </>
  ),
  angry: (
    <>
      <path d="M8 8.6l2.7 1.4M16 8.6l-2.7 1.4" />
      <circle cx="9.7" cy="11.2" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="14.3" cy="11.2" r="0.9" fill="currentColor" stroke="none" />
      <path d="M8.6 16c1-1.2 2.2-1.8 3.4-1.8s2.4.6 3.4 1.8" />
    </>
  ),
  tired: (
    <>
      <path d="M8 10.5h2.5M13.5 10.5H16" />
      <ellipse cx="12" cy="15.3" rx="1.4" ry="1.1" />
    </>
  ),
  custom: (
    <>
      <path d="M9.4 9.4a2.7 2.7 0 1 1 3.9 2.4c-.8.4-1.3 1-1.3 1.9" />
      <circle cx="12" cy="16.8" r="0.9" fill="currentColor" stroke="none" />
    </>
  ),
};

interface Props {
  mood: string | null | undefined;
  size?: number;
  className?: string;
}

export default function MoodIcon({ mood, size = 16, className }: Props) {
  return (
    <svg
      className={`mood-icon${className ? ` ${className}` : ""}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="12" cy="12" r="9" />
      {FACES[normalizeMood(mood)]}
    </svg>
  );
}
