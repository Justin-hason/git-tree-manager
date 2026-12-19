import yayaImage from '../assets/yaya.png';

export type YayaMood = 'normal' | 'celebrate' | 'merge' | 'curious';

export function YayaAvatar({
  size = 96,
  mood = 'normal',
  className = '',
}: {
  size?: number;
  mood?: YayaMood;
  className?: string;
}) {
  return (
    <img
      src={yayaImage}
      width={size}
      height={size}
      alt="芽芽，GitTree 的版本向导"
      className={`yaya-avatar yaya-avatar-${mood} ${className}`}
      draggable={false}
    />
  );
}
