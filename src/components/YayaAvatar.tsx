export type YayaMood = 'normal' | 'celebrate' | 'merge' | 'curious';

export function YayaAvatar({ size = 96, mood = 'normal', className = '' }: { size?: number; mood?: YayaMood; className?: string }) {
  const starEyes = mood === 'celebrate';
  const smiling = mood !== 'curious';
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 120 120"
      className={`yaya-avatar ${className}`}
      role="img"
      aria-label="芽芽，GitTree 的版本向导"
    >
      <ellipse cx="60" cy="111" rx="28" ry="5" fill="#6f4e5c" opacity="0.1" />
      <path d="M27 51c-5-7-4-14 2-17l13 13" fill="#f3a6ba" stroke="#6f4e5c" strokeWidth="2.2" strokeLinejoin="round" />
      <path d="M93 51c5-7 4-14-2-17L78 47" fill="#f3a6ba" stroke="#6f4e5c" strokeWidth="2.2" strokeLinejoin="round" />
      <path d="M25 58c0-21 13-35 35-35s35 14 35 35c0 20-13 37-35 37S25 78 25 58Z" fill="#f47fa3" stroke="#6f4e5c" strokeWidth="2.4" />
      <path d="M33 48c4-13 13-20 27-20s23 7 27 20c-9-5-17-7-27-7s-18 2-27 7Z" fill="#ffd3e1" stroke="#6f4e5c" strokeWidth="2" strokeLinejoin="round" />
      <path d="M34 73c-2 13 6 25 26 26 20-1 28-13 26-26-4 8-12 13-26 13S38 81 34 73Z" fill="#f47fa3" stroke="#6f4e5c" strokeWidth="2.4" strokeLinejoin="round" />
      <path d="M37 56c0-14 9-24 23-24s23 10 23 24c0 15-9 26-23 26S37 71 37 56Z" fill="#fff6f2" stroke="#6f4e5c" strokeWidth="2.2" />
      <path d="M36 52c7-1 12-5 16-12 5 9 11 13 21 14-1-11-7-20-19-22-11 1-18 9-18 20Z" fill="#f3a6ba" stroke="#6f4e5c" strokeWidth="2" strokeLinejoin="round" />
      <path d="M79 39c10-2 18 2 24 9-9 4-17 5-25 2Z" fill="#8fdcc9" stroke="#6f4e5c" strokeWidth="2.2" strokeLinejoin="round" />
      <path d="M91 43c3-4 8-6 14-5-3 4-7 7-13 8Z" fill="#68c7b0" stroke="#6f4e5c" strokeWidth="1.8" strokeLinejoin="round" />
      <circle cx="83" cy="41" r="5" fill="#8fdcc9" stroke="#6f4e5c" strokeWidth="2" />
      {starEyes ? (
        <>
          <path d="m45 55 2 5 5 2-5 2-2 5-2-5-5-2 5-2Z" fill="#6f4e5c" />
          <path d="m74 55 2 5 5 2-5 2-2 5-2-5-5-2 5-2Z" fill="#6f4e5c" />
        </>
      ) : (
        <>
          <ellipse cx="47" cy="58" rx="3.2" ry="4.5" fill="#6f4e5c" />
          <ellipse cx="73" cy="58" rx="3.2" ry="4.5" fill="#6f4e5c" />
          <circle cx="48.2" cy="56.5" r="1.15" fill="#fff" />
          <circle cx="74.2" cy="56.5" r="1.15" fill="#fff" />
        </>
      )}
      {smiling ? (
        <path d="M54 67c3 4 9 4 12 0" stroke="#6f4e5c" strokeWidth="2.2" strokeLinecap="round" />
      ) : (
        <circle cx="60" cy="68" r="2.4" fill="#6f4e5c" />
      )}
      <ellipse cx="39" cy="68" rx="5.5" ry="2.6" fill="#f9b4c5" opacity="0.7" />
      <ellipse cx="81" cy="68" rx="5.5" ry="2.6" fill="#f9b4c5" opacity="0.7" />
      <path d="M43 93h34l5 15c-12 6-32 6-44 0Z" fill="#ffd3e1" stroke="#6f4e5c" strokeWidth="2.4" strokeLinejoin="round" />
      <path d="M57 95c2 2 4 2 6 0" stroke="#6f4e5c" strokeWidth="1.8" strokeLinecap="round" />
      {mood === 'merge' ? (
        <path d="M24 27 20 32l5 5 5-5Zm72 0-4 5 5 5 5-5Z" fill="#8fdcc9" opacity="0.9" />
      ) : null}
    </svg>
  );
}
