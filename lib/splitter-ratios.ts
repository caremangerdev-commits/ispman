/** Splitter ratios and their typical loss (lib/data/splitters.ts). Safe for the browser. */

export const RATIOS = [2, 4, 8, 16, 32, 64] as const
export type Ratio = (typeof RATIOS)[number]

/**
 * Typical loss through a PLC splitter, connectors included, in dB. 1:4 to 1:32
 * are Ubiquiti's published UF-SPLITTER figures; 1:2 and 1:64 follow the same
 * ~3.3 dB per doubling.
 */
export const SPLITTER_LOSS_DB: Record<Ratio, number> = { 2: 4.0, 4: 7.4, 8: 10.5, 16: 13.7, 32: 17.0, 64: 20.5 }

/** An ONU this far below the middle of its splitter's ONUs is pointed out. */
export const WEAK_BY_DB = 3

