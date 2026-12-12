import React from 'react';

interface LogoProps {
  className?: string;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  showWordmark?: boolean;
  textColor?: string;
}

export const ApplyEaseLogo: React.FC<LogoProps> = ({
  className = '',
  size = 'md',
  showWordmark = true,
  textColor = 'text-navy-950'
}) => {
  const sizeMap = {
    sm: { img: 'w-6 h-6', text: 'text-sm sm:text-base' },
    md: { img: 'w-7 h-7 sm:w-8 sm:h-8', text: 'text-lg sm:text-xl' },
    lg: { img: 'w-9 h-9 sm:w-10 sm:h-10', text: 'text-xl sm:text-2xl' },
    xl: { img: 'w-11 h-11 sm:w-14 sm:h-14', text: 'text-2xl sm:text-3xl' }
  };

  const currentSize = sizeMap[size];

  return (
    <div className={`flex items-center gap-2.5 select-none ${className}`}>
      {/* Brand Icon */}
      <img
        src="/assets/aistudio/image_1d90d69f.png"
        alt="ApplyEase Brand Identity"
        className={`${currentSize.img} object-contain rounded-full shrink-0`}
        referrerPolicy="no-referrer"
        onError={(e) => {
          // Fallback inline SVG if image fails to load
          const target = e.currentTarget;
          target.style.display = 'none';
        }}
      />

      {showWordmark && (
        <span className={`font-bold tracking-tight font-sans whitespace-nowrap ${currentSize.text} ${textColor}`}>
          Apply<span className="text-[#dc2626]">Ease</span>
        </span>
      )}
    </div>
  );
};
