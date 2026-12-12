/**
 * A faint tint of the text colour, so it reads the same grey in either theme
 * (the muted fill reads blue on the dark one). Items sit on the text's baseline
 * so the chip sits on the line like a word; an icon, which has none, takes
 * `self-center`.
 */
export const CHIP_FRAME =
  'inline-flex max-w-full items-baseline gap-1 rounded-md bg-foreground/[0.06] px-1.5 align-baseline text-[13px] leading-5 text-foreground transition-colors';
