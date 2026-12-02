import icon from '../../assets/icon.png';

export function BrandIcon({ size = 32 }: { size?: number }) {
  return <img className="brand-icon" src={icon} width={size} height={size} alt="MiHome-Windows" />;
}
