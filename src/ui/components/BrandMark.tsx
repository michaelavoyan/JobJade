/**
 * The JobJade mark: a bright jade J layered over a mirrored deep-jade J on a
 * graphite tile.
 */
export function BrandMark() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="jj-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#181e20" />
          <stop offset="1" stopColor="#0d1113" />
        </linearGradient>
        <linearGradient id="jj-front" x1="0.1" y1="0.05" x2="0.9" y2="0.95">
          <stop offset="0" stopColor="#c9fdef" />
          <stop offset=".48" stopColor="#6fe4c6" />
          <stop offset="1" stopColor="#168d72" />
        </linearGradient>
        <linearGradient id="jj-back" x1="0.1" y1="0.05" x2="0.9" y2="0.95">
          <stop offset="0" stopColor="#62e0c1" />
          <stop offset=".55" stopColor="#26b394" />
          <stop offset="1" stopColor="#0b6452" />
        </linearGradient>
      </defs>
      <rect width="512" height="512" rx="112" fill="url(#jj-bg)" />
      <rect x="20" y="20" width="472" height="472" rx="92" fill="none" stroke="#2c3538" strokeWidth="5" />
      <g transform="translate(332 274) scale(-.76 .76) translate(-232 -258)">
        <path
          d="M 332 126 V 284 C 332 350 290 390 232 390 C 176 390 138 356 132 304"
          fill="none"
          stroke="url(#jj-back)"
          strokeWidth="78"
          strokeLinecap="butt"
          strokeLinejoin="round"
        />
      </g>
      <g transform="translate(180 246) scale(.76) translate(-232 -258)">
        <path
          d="M 332 126 V 284 C 332 350 290 390 232 390 C 176 390 138 356 132 304"
          fill="none"
          stroke="#0b0d0e"
          strokeOpacity="0.45"
          strokeWidth="86"
          strokeLinecap="butt"
          strokeLinejoin="round"
          transform="translate(5 9)"
        />
        <path
          d="M 332 126 V 284 C 332 350 290 390 232 390 C 176 390 138 356 132 304"
          fill="none"
          stroke="url(#jj-front)"
          strokeWidth="78"
          strokeLinecap="butt"
          strokeLinejoin="round"
        />
        <path
          d="M 332 126 V 284 C 332 350 290 390 232 390"
          fill="none"
          stroke="#effff9"
          strokeOpacity="0.35"
          strokeWidth="0.9"
          transform="translate(-18 0)"
        />
      </g>
    </svg>
  );
}
