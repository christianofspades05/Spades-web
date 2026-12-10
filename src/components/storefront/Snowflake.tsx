/** Small snowflake line icon (decorative, under 1 KB). Used by the
 *  Christmas theme: the logo ornament and collection titles. */
export function Snowflake({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
    >
      <path d="M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7M12 2l-2.5 2.5M12 2l2.5 2.5M12 22l-2.5-2.5M12 22l2.5-2.5" />
    </svg>
  )
}

/**
 * A collection title. Outside the Christmas season it renders exactly the
 * plain text as before. In season (CSS, html[data-season]) the text
 * becomes a red label with white text (5.9:1 — red *text* on the pine
 * background would only be 2.6:1) with a gold snowflake on each side.
 */
export function SeasonalTitle({ children }: { children: React.ReactNode }) {
  return (
    <>
      <Snowflake className="xmas-only sf-title-flake mr-2 inline-block h-[0.9em] w-[0.9em] align-[-0.1em] text-[#b8901f] dark:text-[#d4af37]" />
      <span className="sf-xmas-title">{children}</span>
      <Snowflake className="xmas-only sf-title-flake ml-2 inline-block h-[0.9em] w-[0.9em] align-[-0.1em] text-[#b8901f] dark:text-[#d4af37]" />
    </>
  )
}
