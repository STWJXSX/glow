export const LOCKER_FORMATS = ['auto', 'webp', 'jpeg', 'animated-webp'] as const;
export type LockerFormat = typeof LOCKER_FORMATS[number];

export function isLockerFormat(value: unknown): value is LockerFormat {
  return typeof value === 'string' && LOCKER_FORMATS.some(format => value === format);
}

export function selectLockerFormat(format: LockerFormat | undefined, checker: boolean, pixels: number) {
  if (format && format !== 'auto') return format;
  return checker && pixels > 4_000_000 ? 'jpeg' : 'webp';
}
