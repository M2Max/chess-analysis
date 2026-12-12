import type { SVGProps } from "react";

/**
 * Small line-icon set used by the Fjord shell and the redesigned pages.
 * 1.6px stroke, round caps, 24px viewBox. Keep them monochrome.
 */
type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function IconSvg({ size = 20, className, ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={className}
      {...props}
    />
  );
}

export function TodayIcon(p: IconProps) {
  return (
    <IconSvg {...p}>
      <path d="M3 11.5 12 3l9 8.5" />
      <path d="M5 10.5V21h14V10.5" />
    </IconSvg>
  );
}

export function UsersIcon(p: IconProps) {
  return (
    <IconSvg {...p}>
      <circle cx="9" cy="8" r="3" />
      <path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6" />
      <circle cx="17" cy="9" r="2.5" />
      <path d="M15 14.5c2.8 0 5 2.2 5 5" />
    </IconSvg>
  );
}

export function GamesIcon(p: IconProps) {
  return (
    <IconSvg {...p}>
      <path d="M4 6h16M4 12h16M4 18h16" />
      <circle cx="7" cy="6" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="7" cy="12" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="7" cy="18" r="0.9" fill="currentColor" stroke="none" />
    </IconSvg>
  );
}

export function BookIcon(p: IconProps) {
  return (
    <IconSvg {...p}>
      <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v18H6.5A2.5 2.5 0 0 0 4 23.5z" />
      <path d="M8 7h8M8 11h6" />
    </IconSvg>
  );
}

export function ChartIcon(p: IconProps) {
  return (
    <IconSvg {...p}>
      <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
    </IconSvg>
  );
}

export function SettingsIcon(p: IconProps) {
  return (
    <IconSvg {...p}>
      <path d="M4 6h16M4 12h16M4 18h16" />
      <circle cx="8" cy="6" r="2" />
      <circle cx="16" cy="12" r="2" />
      <circle cx="10" cy="18" r="2" />
    </IconSvg>
  );
}

export function SearchIcon(p: IconProps) {
  return (
    <IconSvg {...p}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-4-4" />
    </IconSvg>
  );
}

export function ChevronDownIcon(p: IconProps) {
  return (
    <IconSvg {...p}>
      <path d="m6 9 6 6 6-6" />
    </IconSvg>
  );
}

export function ChevronRightIcon(p: IconProps) {
  return (
    <IconSvg {...p}>
      <path d="m9 6 6 6-6 6" />
    </IconSvg>
  );
}

export function ArrowLeftIcon(p: IconProps) {
  return (
    <IconSvg {...p}>
      <path d="M19 12H5m6-6-6 6 6 6" />
    </IconSvg>
  );
}

export function ArrowRightIcon(p: IconProps) {
  return (
    <IconSvg {...p}>
      <path d="M5 12h14m-6-6 6 6-6 6" />
    </IconSvg>
  );
}

export function PlusIcon(p: IconProps) {
  return (
    <IconSvg {...p}>
      <path d="M12 5v14M5 12h14" />
    </IconSvg>
  );
}

export function SunIcon(p: IconProps) {
  return (
    <IconSvg {...p}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
    </IconSvg>
  );
}

export function MoonIcon(p: IconProps) {
  return (
    <IconSvg {...p}>
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
    </IconSvg>
  );
}

export function GlobeIcon(p: IconProps) {
  return (
    <IconSvg {...p}>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c2.5 2.5 3.8 5.6 3.8 9S14.5 18.5 12 21c-2.5-2.5-3.8-5.6-3.8-9S9.5 5.5 12 3z" />
    </IconSvg>
  );
}

export function SystemIcon(p: IconProps) {
  return (
    <IconSvg {...p}>
      <rect x="3" y="4" width="18" height="13" rx="2" />
      <path d="M8 21h8M12 17v4" />
    </IconSvg>
  );
}

export function WarnIcon(p: IconProps) {
  return (
    <IconSvg {...p}>
      <path d="M10.3 4.2 2.8 17.3A1.7 1.7 0 0 0 4.3 20h15.4a1.7 1.7 0 0 0 1.5-2.7L13.7 4.2a2 2 0 0 0-3.4 0z" />
      <path d="M12 9v4M12 16.5h.01" />
    </IconSvg>
  );
}

export function SparkIcon(p: IconProps) {
  return (
    <IconSvg {...p}>
      <path d="m12 3 2.6 5.6 6.1.8-4.5 4.3 1.1 6-5.3-2.9-5.3 2.9 1.1-6L3.3 9.4l6.1-.8z" />
    </IconSvg>
  );
}

export function PlayIcon(p: IconProps) {
  return (
    <IconSvg {...p}>
      <path d="M8 5v14l11-7z" fill="currentColor" stroke="none" />
    </IconSvg>
  );
}

export function EngineIcon(p: IconProps) {
  return (
    <IconSvg {...p}>
      <rect x="5" y="7" width="14" height="12" rx="2" />
      <path d="M9 3v4M15 3v4M9 21v-2M15 21v-2M3 11h2M3 15h2M19 11h2M19 15h2" />
    </IconSvg>
  );
}

export function CloseIcon(p: IconProps) {
  return (
    <IconSvg {...p}>
      <path d="M6 6l12 12M18 6 6 18" />
    </IconSvg>
  );
}

export function CalendarIcon(p: IconProps) {
  return (
    <IconSvg {...p}>
      <path d="M8 2v4M16 2v4M3 9h18" />
      <rect x="4" y="4" width="16" height="17" rx="2" />
    </IconSvg>
  );
}

export function ResetIcon(p: IconProps) {
  return (
    <IconSvg {...p}>
      <path d="M6 6l12 12M18 6 6 18" />
    </IconSvg>
  );
}

export function SortDescIcon(p: IconProps) {
  return (
    <IconSvg {...p}>
      <path d="M7 4v16M3 8l4-4 4 4M13 7h8M14 12h7M15 17h6" />
    </IconSvg>
  );
}

export function SortAscIcon(p: IconProps) {
  return (
    <IconSvg {...p}>
      <path d="M7 20V4M3 16l4 4 4-4M13 7h8M14 12h7M15 17h6" />
    </IconSvg>
  );
}

