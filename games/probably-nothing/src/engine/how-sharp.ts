import type { Quality } from "../settings.ts";

/** Dots of the whole picture. A page on a phone is small, and its screen has three dots for each of its pixels: counted in those of the page alone, the picture would be a blur there. */
const LEAST_DOTS: Record<Quality, number> = { low: 1.2e6, medium: 1.5e6, high: 2e6 };
/** Dots for each pixel of the page, for a page that is large. */
const DOTS_PER_PIXEL: Record<Quality, number> = { low: 1, medium: 1, high: 1.5 };
/** However dense the screen, more dots than this don't fit in a frame. A little over 1080p. */
const MOST_DOTS = 2.4e6;

/** Dots for each pixel of the page: how many are drawn, and how many are shown. */
export function sharpnessOf(quality: Quality, { width, height, dense }: { width: number; height: number; dense: number }): { drawn: number; shown: number } {
  const ratioFor = (dots: number) => Math.sqrt(dots / Math.max(1, width * height));
  const shown = Math.min(dense, ratioFor(MOST_DOTS));
  return { drawn: Math.min(shown, Math.max(DOTS_PER_PIXEL[quality], ratioFor(LEAST_DOTS[quality]))), shown };
}
