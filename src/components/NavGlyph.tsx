export type NavGlyphName = 'start' | 'cloud' | 'project' | 'parallel' | 'records' | 'settings';

export function NavGlyph({ name, size = 22, className = '' }: { name: NavGlyphName; size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={`nav-glyph nav-glyph-${name} ${className}`}
      aria-hidden="true"
    >
      {name === 'start' && (
        <>
          <path d="M4.5 10.8 12 4.5l7.5 6.3v7.1a1.6 1.6 0 0 1-1.6 1.6H6.1a1.6 1.6 0 0 1-1.6-1.6Z" fill="currentColor" fillOpacity="0.12" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
          <path d="M9.2 19.5v-5.3h5.6v5.3" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
          <path d="m18.6 3.6.7 1.6 1.6.7-1.6.7-.7 1.6-.7-1.6-1.6-.7 1.6-.7Z" fill="var(--accent-mint)" />
        </>
      )}
      {name === 'cloud' && (
        <>
          <path d="M7.2 18.5h9.5a3.6 3.6 0 0 0 .5-7.2A5.7 5.7 0 0 0 6.4 9.9a4.3 4.3 0 0 0 .8 8.6Z" fill="currentColor" fillOpacity="0.12" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
          <circle cx="12" cy="12.4" r="2" fill="var(--accent-mint)" />
          <path d="M9.1 16.7h5.8M9.4 16.7v-1.3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </>
      )}
      {name === 'project' && (
        <>
          <path d="M3.6 7.4A1.9 1.9 0 0 1 5.5 5.5h4l1.8 2h7.2a1.9 1.9 0 0 1 1.9 1.9v7.7a1.9 1.9 0 0 1-1.9 1.9H5.5a1.9 1.9 0 0 1-1.9-1.9Z" fill="currentColor" fillOpacity="0.12" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
          <path d="M12 10.2v6.9M12 13.2c0-1.6 1.2-2.7 3.2-2.7M12 15.4c0 1.4-1.1 2.2-2.8 2.2" stroke="var(--accent-mint)" strokeWidth="1.8" strokeLinecap="round" />
          <circle cx="12" cy="10" r="1.3" fill="var(--accent-mint)" />
        </>
      )}
      {name === 'parallel' && (
        <>
          <path d="M7.2 4.8v14.4M7.2 10.4c0-2.7 2.4-4.6 6.4-4.6h3.1M7.2 14.4c0 2.2 1.8 3.8 4.8 3.8h5.1" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
          <circle cx="7.2" cy="4.8" r="1.8" fill="var(--accent-mint)" />
          <circle cx="17.2" cy="5.8" r="1.8" fill="currentColor" fillOpacity="0.22" stroke="currentColor" strokeWidth="1.6" />
          <circle cx="17.7" cy="18.2" r="1.8" fill="var(--accent-mint)" />
        </>
      )}
      {name === 'records' && (
        <>
          <path d="M6.1 4.6h9.3a3.2 3.2 0 0 1 3.2 3.2v9.3a2.1 2.1 0 0 1-2.1 2.1H7.6a2.1 2.1 0 0 1-2.1-2.1V5.2c0-.3.3-.6.6-.6Z" fill="currentColor" fillOpacity="0.12" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
          <path d="M8.7 8.4h5.8M8.7 11.6h7M8.7 14.8h4.2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
          <path d="M8.1 18.5a2.2 2.2 0 0 1 2.2-2.2h7.4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        </>
      )}
      {name === 'settings' && (
        <>
          <path d="m12 3.8 1.6 1.5 2.1-.5.6 2 1.9 1.1-.7 2 .7 2-1.9 1.1-.6 2-2.1-.5L12 19.8l-1.6-1.5-2.1.5-.6-2-1.9-1.1.7-2-.7-2 1.9-1.1.6-2 2.1.5Z" fill="currentColor" fillOpacity="0.12" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
          <circle cx="12" cy="12" r="2.5" fill="var(--accent-mint)" stroke="currentColor" strokeWidth="1.3" />
        </>
      )}
    </svg>
  );
}
