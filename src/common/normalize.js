const COUNTRY_CALLING_CODES = {
  IN: '91',
  US: '1',
  CA: '1',
  GB: '44',
  AU: '61',
  AE: '971',
  SG: '65',
  DE: '49',
  FR: '33',
  JP: '81',
  TH: '66',
  MY: '60',
  ID: '62',
};

export function normalizeEmail(email) {
  if (!email) return null;
  const trimmed = String(email).trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

export function normalizePhoneE164(phone, defaultCountry = 'IN') {
  if (!phone) return null;
  const raw = String(phone).trim();
  if (!raw) return null;

  if (raw.startsWith('+')) {
    const digits = raw.slice(1).replace(/\D/g, '');
    return digits.length >= 7 && digits.length <= 15 ? `+${digits}` : null;
  }

  let digits = raw.replace(/\D/g, '');
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
    return digits.length >= 7 && digits.length <= 15 ? `+${digits}` : null;
  }

  if (digits.startsWith('0')) {
    digits = digits.slice(1);
  }

  const callingCode = COUNTRY_CALLING_CODES[String(defaultCountry || 'IN').toUpperCase()] || '91';
  if (digits.length >= 11 && digits.startsWith(callingCode) && digits.length <= 15) {
    return `+${digits}`;
  }

  const combined = `${callingCode}${digits}`;
  return combined.length >= 7 && combined.length <= 15 ? `+${combined}` : null;
}
