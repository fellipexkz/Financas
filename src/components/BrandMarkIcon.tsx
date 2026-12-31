interface BrandMarkIconProps {
  className?: string;
}

/**
 * Optimized inline SVG brand mark matching /public/icon.svg so the logo
 * renders immediately on first paint without waiting for icon web fonts.
 */
export function BrandMarkIcon({ className = "app-icon brand-mark-svg" }: BrandMarkIconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      width="1em"
      height="1em"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="4" y="4.5" width="13.5" height="4.2" rx="1.6" fill="currentColor" opacity="0.45" />
      <rect x="2.5" y="7" width="19" height="12.5" rx="3" fill="currentColor" />
      <rect x="14.5" y="11" width="7" height="4.5" rx="1.6" fill="#cdf1df" fillOpacity="0.92" className="brand-mark-clasp" />
      <circle cx="17.2" cy="13.25" r="0.95" fill="currentColor" />
    </svg>
  );
}
