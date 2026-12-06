interface Props {
  size?: number;
}

/**
 * Rocktier Journal brand mark (2026-12-05): hardcover cipher notebook with a
 * centred keyhole and the single top-right #FF4A3D pip. Geometry follows
 * `designs/rocktier-8-logos-2026-12-05.fig`; no emoji, no second pip after the
 * wordmark (the top bar already owns the only `.breath-lamp`).
 */
export default function JnLogo({ size = 32 }: Props) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      role="img"
      aria-label="Rocktier Journal"
    >
      <rect x="1" y="1" width="46" height="46" rx="12" fill="#0A0B0D" />
      <rect
        x="12"
        y="9"
        width="24"
        height="30"
        rx="3"
        stroke="#FFFFFF"
        strokeWidth="2"
      />
      <path d="M18 9v30" stroke="#FFFFFF" strokeWidth="1.5" opacity=".55" />
      <circle cx="26" cy="21" r="4" fill="#FFFFFF" />
      <path d="M25 24h2l1 7h-4l1-7Z" fill="#FFFFFF" />
      <circle cx="38" cy="10" r="3" fill="#FF4A3D" />
    </svg>
  );
}
