export function BrandMascot({ size = 86, className = '' }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 120 120"
      fill="none"
      className={`brand-mascot ${className}`}
      role="img"
      aria-label="GitTree 树芽灵"
    >
      <ellipse cx="60" cy="109" rx="30" ry="6" fill="var(--mascot-ink)" opacity="0.1" />
      <path d="M60 19c-3-9-10-12-18-11 2 8 8 14 18 16" fill="var(--mascot-mint)" stroke="var(--mascot-ink)" strokeWidth="2.2" strokeLinejoin="round" />
      <path d="M61 20c3-8 10-11 17-10-2 7-8 13-17 15" fill="var(--mascot-pink)" stroke="var(--mascot-ink)" strokeWidth="2.2" strokeLinejoin="round" />
      <path d="M60 20v12" stroke="var(--mascot-ink)" strokeWidth="2.2" strokeLinecap="round" />
      <path
        d="M30 51c0-17 12-28 30-28s30 11 30 28c0 12-4 21-11 28-2 11-9 17-19 17s-17-6-19-17c-7-7-11-16-11-28Z"
        fill="var(--mascot-cream)"
        stroke="var(--mascot-ink)"
        strokeWidth="2.4"
        strokeLinejoin="round"
      />
      <path d="M31 49 23 35c-1-2 0-4 2-5l14-4 7 14Z" fill="var(--mascot-pink)" stroke="var(--mascot-ink)" strokeWidth="2.2" strokeLinejoin="round" />
      <path d="M89 49 97 35c1-2 0-4-2-5l-14-4-7 14Z" fill="var(--mascot-pink)" stroke="var(--mascot-ink)" strokeWidth="2.2" strokeLinejoin="round" />
      <path d="M35 49c2-9 9-14 14-11l5 9-10 10Z" fill="var(--mascot-cream)" />
      <path d="M85 49c-2-9-9-14-14-11l-5 9 10 10Z" fill="var(--mascot-cream)" />
      <ellipse cx="46" cy="66" rx="3.4" ry="4.6" fill="var(--mascot-ink)" />
      <ellipse cx="74" cy="66" rx="3.4" ry="4.6" fill="var(--mascot-ink)" />
      <circle cx="47.2" cy="64.4" r="1.2" fill="#fff" />
      <circle cx="75.2" cy="64.4" r="1.2" fill="#fff" />
      <path d="M55 74c2 3 8 3 10 0" stroke="var(--mascot-ink)" strokeWidth="2.2" strokeLinecap="round" />
      <ellipse cx="37" cy="75" rx="6" ry="3" fill="var(--mascot-pink)" opacity="0.5" />
      <ellipse cx="83" cy="75" rx="6" ry="3" fill="var(--mascot-pink)" opacity="0.5" />
      <path d="M49 95h22v9a4 4 0 0 1-4 4H53a4 4 0 0 1-4-4Z" fill="var(--mascot-mint)" stroke="var(--mascot-ink)" strokeWidth="2.2" strokeLinejoin="round" />
      <path d="M60 96v11M55 101h10" stroke="var(--mascot-ink)" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}
