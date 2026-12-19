import { useId } from 'react';
import avatarLight from '../assets/yaya-avatar-light.png';
import avatarNight from '../assets/yaya-avatar-night.png';
import illustrationLight from '../assets/yaya-light.png';
import illustrationNight from '../assets/yaya-night.png';

export type YayaMood = 'normal' | 'celebrate' | 'merge' | 'curious';

/**
 * Uses head-and-shoulders crops for small UI avatars (clear at 44–92px) and the
 * full supplied illustration for the hero. The night artwork is selected by the
 * app theme CSS, without changing component state.
 */
export function YayaAvatar({
  size = 96,
  mood = 'normal',
  variant = 'avatar',
  className = '',
}: {
  size?: number;
  mood?: YayaMood;
  variant?: 'avatar' | 'illustration';
  className?: string;
}) {
  const clipId = `yaya-clip-${useId().replace(/:/g, '')}`;
  const lightSrc = variant === 'illustration' ? illustrationLight : avatarLight;
  const nightSrc = variant === 'illustration' ? illustrationNight : avatarNight;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 512 512"
      className={`yaya-avatar yaya-avatar-${variant} yaya-mood-${mood} ${className}`}
      role="img"
      aria-label="芽芽，GitTree 的版本向导"
    >
      <title>芽芽，GitTree 的版本向导</title>
      <defs>
        <clipPath id={clipId}>
          {variant === 'illustration' ? <rect width="512" height="512" rx="86" /> : <circle cx="256" cy="256" r="256" />}
        </clipPath>
      </defs>
      <image
        href={lightSrc}
        x="0"
        y="0"
        width="512"
        height="512"
        preserveAspectRatio="xMidYMid slice"
        clipPath={`url(#${clipId})`}
        className="yaya-img yaya-img-light"
      />
      <image
        href={nightSrc}
        x="0"
        y="0"
        width="512"
        height="512"
        preserveAspectRatio="xMidYMid slice"
        clipPath={`url(#${clipId})`}
        className="yaya-img yaya-img-night"
      />
    </svg>
  );
}
