// Helpers to bind hex-string inputs as BYTEA parameters in pg.

export function hexToBuffer(hex: string): Buffer {
  const stripped = hex.startsWith('0x') || hex.startsWith('0X') ? hex.slice(2) : hex;
  return Buffer.from(stripped, 'hex');
}

export function maybeHexToBuffer(hex: string | undefined): Buffer | null {
  return hex ? hexToBuffer(hex) : null;
}
