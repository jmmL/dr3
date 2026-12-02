import React from 'react';

interface IconProps {
  readonly size?: number;
  readonly className?: string;
}

export const CrownIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" className={className} aria-hidden="true">
    <path d="M2 12.5h12v1.5H2v-1.5zm0-1L1 5l3.5 2.5L8 3l3.5 4.5L15 5l-1 6.5H2z" />
  </svg>
);

export const SwordsIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="square" className={className} aria-hidden="true">
    <path d="M3 13l10-10M10.5 3H13v2.5M4.5 9.5l2 2M13 13L3 3M5.5 3H3v2.5M11.5 9.5l-2 2" />
  </svg>
);

export const ShipIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" className={className} aria-hidden="true">
    <path d="M7.5 2h1v8h-1V2zm1 1l4.5 5.5H8.5V3zM7 4.5L3.5 8.5H7v-4zM2 10h12l-1.5 3.5h-9L2 10z" />
  </svg>
);

export const ScrollIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className={className} aria-hidden="true">
    <rect x="3.5" y="2.5" width="9" height="11" rx="1" />
    <path d="M5.5 6h5M5.5 8.5h5M5.5 11h3" />
  </svg>
);

export const CastleIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" className={className} aria-hidden="true">
    <path d="M2 3h2v2h2V3h4v2h2V3h2v11H9.5v-3.5h-3V14H2V3z" />
  </svg>
);

export const AnchorIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className={className} aria-hidden="true">
    <circle cx="8" cy="3.5" r="1.5" />
    <path d="M8 5v8.5M5.5 7.5h5M3.5 10c0 2.5 2 3.5 4.5 3.5s4.5-1 4.5-3.5" />
  </svg>
);

export const PanelRightIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className={className} aria-hidden="true">
    <rect x="2" y="2.5" width="12" height="11" rx="1" />
    <path d="M10 2.5v11" />
  </svg>
);

export const GridIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" className={className} aria-hidden="true">
    <polygon points="8,1.5 13.5,4.7 13.5,11.3 8,14.5 2.5,11.3 2.5,4.7" />
  </svg>
);

export const CrosshairIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" className={className} aria-hidden="true">
    <circle cx="8" cy="8" r="4.5" />
    <path d="M8 1.5v2.5M8 12v2.5M1.5 8H4M12 8h2.5" />
  </svg>
);

export const UndoIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" className={className} aria-hidden="true">
    <path d="M4.5 6.5H10a3.5 3.5 0 1 1 0 7H6.5" />
    <path d="M6.5 4L4 6.5 6.5 9" />
  </svg>
);

export const MenuIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className={className} aria-hidden="true">
    <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
  </svg>
);
