"use client";
// Small inline icon set (24×24, stroke) so benbot has no icon-library dependency.
import { useId, type ReactNode, type SVGProps } from "react";

type P = { size?: number; className?: string; strokeWidth?: number } & Omit<SVGProps<SVGSVGElement>, "children">;
const I = (paths: ReactNode) => function Icon({ size = 16, strokeWidth = 2, className, ...rest }: P) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth}
      strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true" {...rest}>{paths}</svg>
  );
};

export const IPlus = I(<path d="M12 5v14M5 12h14" />);
export const ICode = I(<path d="m16 18 6-6-6-6M8 6l-6 6 6 6" />);
export const IX = I(<path d="M18 6 6 18M6 6l12 12" />);
export const IArrowUp = I(<path d="m5 12 7-7 7 7M12 19V5" />);
export const ISquare = I(<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" />);
export const IClip = I(<path d="m21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l8.6-8.6a4 4 0 0 1 5.7 5.7l-8.6 8.5a2 2 0 0 1-2.8-2.8l8.5-8.5" />);
export const IChevronDown = I(<path d="m6 9 6 6 6-6" />);
export const IChevronRight = I(<path d="m9 18 6-6-6-6" />);
export const IChevronLeft = I(<path d="m15 18-6-6 6-6" />);
export const ICopy = I(<><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></>);
export const ICheck = I(<path d="M20 6 9 17l-5-5" />);
export const IRetry = I(<><path d="M3 12a9 9 0 0 1 15-6.7L21 8" /><path d="M21 3v5h-5" /><path d="M21 12a9 9 0 0 1-15 6.7L3 16" /><path d="M8 16H3v5" /></>);
export const ITool = I(<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z" />);
export const IFile = I(<><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z" /><path d="M14 2v4a2 2 0 0 0 2 2h4" /></>);
export const ISearch = I(<><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></>);
export const IGlobe = I(<><circle cx="12" cy="12" r="10" /><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20M2 12h20" /></>);
export const ILink = I(<><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" /><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" /></>);
export const IExternal = I(<><path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /></>);
export const ISparkle = I(<path d="M9.9 15.5A2 2 0 0 0 8.5 14.1l-6.1-1.6a.5.5 0 0 1 0-1l6.1-1.6A2 2 0 0 0 9.9 8.5l1.6-6.1a.5.5 0 0 1 1 0l1.6 6.1a2 2 0 0 0 1.4 1.4l6.1 1.6a.5.5 0 0 1 0 1l-6.1 1.6a2 2 0 0 0-1.4 1.4l-1.6 6.1a.5.5 0 0 1-1 0z" />);
export const IBrain = I(<><path d="M12 5a3 3 0 1 0-6 .1 4 4 0 0 0-2.5 5.8 4 4 0 0 0 .6 6.6A4 4 0 1 0 12 18z" /><path d="M12 5a3 3 0 1 1 6 .1 4 4 0 0 1 2.5 5.8 4 4 0 0 1-.6 6.6A4 4 0 1 1 12 18z" /><path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4" /></>);
export const IAlert = I(<><circle cx="12" cy="12" r="10" /><path d="M12 8v4M12 16h.01" /></>);
export const IShield = I(<><path d="M20 13c0 5-3.5 7.5-7.7 9a1 1 0 0 1-.7 0C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.2-2.7a1.2 1.2 0 0 1 1.6 0C14.5 3.8 17 5 19 5a1 1 0 0 1 1 1z" /><path d="M12 8v4M12 16h.01" /></>);
export const ICalendar = I(<><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></>);
export const IPin = I(<><path d="M20 10c0 5-5.5 10.2-7.4 11.8a1 1 0 0 1-1.2 0C9.5 20.2 4 15 4 10a8 8 0 0 1 16 0" /><circle cx="12" cy="10" r="3" /></>);
export const IUsers = I(<><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8" /></>);
export const IUp = I(<><path d="M16 7h6v6" /><path d="m22 7-8.5 8.5-5-5L2 17" /></>);
export const IDown = I(<><path d="M16 17h6v-6" /><path d="m22 17-8.5-8.5-5 5L2 7" /></>);
export const IFlat = I(<path d="M5 12h14" />);
export const ITrash = I(<><path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></>);
export const IPencil = I(<path d="M21.2 6.8a2.8 2.8 0 0 0-4-4L3.8 16.2a2 2 0 0 0-.5.8l-1.3 4.4a.5.5 0 0 0 .6.6l4.4-1.3a2 2 0 0 0 .8-.5z" />);
export const IHistory = I(<><path d="M3 12a9 9 0 1 0 9-9 9.8 9.8 0 0 0-6.7 2.7L3 8" /><path d="M3 3v5h5M12 7v5l4 2" /></>);
export const IPlay = I(<path d="m6 3 14 9-14 9z" fill="currentColor" />);
export const ITicket = I(<><path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z" /><path d="M13 5v2M13 17v2M13 11v2" /></>);
export const IBook = I(<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20" />);
export const IImage = I(<><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" /></>);
export const IMax = I(<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />);
export const IMin = I(<path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" />);

/** benbot: a robot with curly hair and a 70s stache. `tile` = app icon on a sunset tile; `mark` = just the head. */
export function BenbotIcon({ size = 24, variant = "mark", className, title }: { size?: number; variant?: "mark" | "tile"; className?: string; title?: string }) {
  const u = useId().replace(/:/g, "");
  const id = (s: string) => `bb${u}${s}`;
  const tile = variant === "tile";
  return (
    <svg width={size} height={size} viewBox={tile ? "0 0 512 512" : "100 42 312 386"} className={className}
      role={title ? "img" : undefined} aria-hidden={title ? undefined : true} aria-label={title}>
      <defs>
        <linearGradient id={id("sky")} x1="0" y1="0" x2="0" y2="512" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#ffc145" /><stop offset=".48" stopColor="#f4743b" /><stop offset="1" stopColor="#9b3a6e" />
        </linearGradient>
        <linearGradient id={id("steel")} x1="0" y1="190" x2="0" y2="400" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#f6f8fb" /><stop offset="1" stopColor="#c3cedb" />
        </linearGradient>
        <linearGradient id={id("hair")} x1="0" y1="90" x2="0" y2="260" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#7a4b25" /><stop offset="1" stopColor="#4a2c14" />
        </linearGradient>
        <radialGradient id={id("eye")} cx=".5" cy=".5" r=".5">
          <stop offset="0" stopColor="#e9fdff" /><stop offset=".45" stopColor="#6fe3ff" /><stop offset="1" stopColor="#1fa6d6" />
        </radialGradient>
        <clipPath id={id("tile")}><rect width="512" height="512" rx="116" /></clipPath>
      </defs>
      {tile && (
        <g clipPath={`url(#${id("tile")})`}>
          <rect width="512" height="512" fill={`url(#${id("sky")})`} />
          <g fill="#fff" opacity=".13"><rect y="300" width="512" height="14" /><rect y="330" width="512" height="11" /><rect y="356" width="512" height="8" /><rect y="378" width="512" height="5" /></g>
          <path d="M86 512 C 100 456 150 430 256 426 C 362 430 412 456 426 512 Z" fill="#2b3a67" />
          <path d="M222 412 L188 478 L256 446 Z" fill="#fff4e0" /><path d="M290 412 L324 478 L256 446 Z" fill="#fff4e0" />
          <path d="M228 440 Q256 478 284 440" fill="none" stroke="#ffd23f" strokeWidth="4" />
          <circle cx="256" cy="472" r="11" fill="#ffd23f" stroke="#c98d00" strokeWidth="3" />
        </g>
      )}
      <rect x="250" y="70" width="12" height="70" rx="6" fill="#8ea0b6" />
      <circle cx="256" cy="66" r="15" fill="#ffd23f" stroke="#c98d00" strokeWidth="3" />
      {tile && <rect x="226" y="384" width="60" height="40" rx="10" fill="#9fb0c3" />}
      <rect x="110" y="262" width="34" height="70" rx="14" fill="#9fb0c3" />
      <rect x="368" y="262" width="34" height="70" rx="14" fill="#9fb0c3" />
      <rect x="134" y="176" width="244" height="224" rx="66" fill={`url(#${id("steel")})`} />
      <g fill={`url(#${id("hair")})`}>
        <circle cx="142" cy="232" r="30" /><circle cx="152" cy="190" r="36" /><circle cx="186" cy="156" r="40" /><circle cx="230" cy="136" r="42" />
        <circle cx="282" cy="136" r="42" /><circle cx="326" cy="156" r="40" /><circle cx="360" cy="190" r="36" /><circle cx="370" cy="232" r="30" />
        <rect x="150" y="160" width="212" height="66" rx="30" />
      </g>
      {size >= 40 && (
        <g fill="none" stroke="#2f1a09" strokeWidth="7" strokeLinecap="round" opacity=".55">
          <path d="M132 236 a12 12 0 1 1 18 8" /><path d="M144 192 a13 13 0 1 1 20 9" /><path d="M178 156 a14 14 0 1 1 22 10" /><path d="M222 132 a15 15 0 1 1 23 10" />
          <path d="M274 132 a15 15 0 1 1 23 10" /><path d="M318 156 a14 14 0 1 1 22 10" /><path d="M352 192 a13 13 0 1 1 20 9" /><path d="M362 236 a12 12 0 1 1 18 8" />
          <path d="M200 204 a12 12 0 1 1 18 8" /><path d="M248 186 a12 12 0 1 1 18 8" /><path d="M296 204 a12 12 0 1 1 18 8" />
        </g>
      )}
      <rect x="166" y="250" width="180" height="62" rx="31" fill="#1d2a44" />
      <circle cx="212" cy="281" r="16" fill={`url(#${id("eye")})`} /><circle cx="300" cy="281" r="16" fill={`url(#${id("eye")})`} />
      <circle cx="206" cy="275" r="4.5" fill="#fff" /><circle cx="294" cy="275" r="4.5" fill="#fff" />
      <path d="M232 372 Q256 388 280 372" fill="none" stroke="#3a4a68" strokeWidth="7" strokeLinecap="round" />
      <path d="M256 330 C 238 316 200 314 180 332 C 166 345 168 372 158 398 C 186 394 202 370 212 358 C 226 350 242 352 256 344 C 270 352 286 350 300 358 C 310 370 326 394 354 398 C 344 372 346 345 332 332 C 312 314 274 316 256 330 Z" fill={`url(#${id("hair")})`} />
    </svg>
  );
}
