/**
 * WhatsApp pairing takes a plain international number: digits only, no plus.
 * Accepts common user formatting and rejects anything that is not a plausible
 * E.164 subscriber number.
 */
export function normalizePhoneNumber(input: string): string | null {
  const cleaned = input.trim().replace(/[\s().-]/g, '');
  const withoutPlus = cleaned.startsWith('+') ? cleaned.slice(1) : cleaned;
  if (!/^\d+$/.test(withoutPlus)) return null;
  if (withoutPlus.length < 7 || withoutPlus.length > 15) return null;
  if (withoutPlus.startsWith('0')) return null;
  return withoutPlus;
}

/** Keeps the country code and last two digits, masks the middle. */
export function maskPhoneNumber(phone: string): string {
  if (phone.length <= 5) return `+${phone}`;
  return `+${phone.slice(0, phone.length - 4)}${'*'.repeat(4)}`;
}

/**
 * Builds an international number from a dial code and a locally typed number.
 * A pasted full number (local part already starting with the dial code) and a
 * leading trunk zero are both handled.
 */
export function composePhoneNumber(countryCode: string, localNumber: string): string | null {
  const code = countryCode.replace(/[^0-9]/g, '');
  if (!code) return null;
  let local = localNumber.replace(/[^0-9]/g, '');
  if (!local) return null;
  if (local.startsWith(code) && local.length > code.length + 5) {
    local = local.slice(code.length);
  }
  local = local.replace(/^0+/, '');
  if (!local) return null;
  return code + local;
}
