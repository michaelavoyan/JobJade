/** The jade support heart used in the header, footer, and docs. */
export function SupportHeart({ id = "support-heart-gradient" }: { id?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#8ff2d2" />
          <stop offset="1" stopColor="#1fb58c" />
        </linearGradient>
      </defs>
      <path
        fill={`url(#${id})`}
        d="M12 20.6C12 20.6 3.2 15 3.2 8.9C3.2 5.9 5.5 3.7 8.1 3.7C9.8 3.7 11.3 4.6 12 6C12.7 4.6 14.2 3.7 15.9 3.7C18.5 3.7 20.8 5.9 20.8 8.9C20.8 15 12 20.6 12 20.6Z"
      />
    </svg>
  );
}
