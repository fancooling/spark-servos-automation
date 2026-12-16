export function decodeHtml(str: string): string {
  return String(str || '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCharCode(parseInt(dec, 10)));
}

export function cleanText(htmlFragment: string): string {
  return decodeHtml(String(htmlFragment || '').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

export function escapeFormulaStr(value: string): string {
  return String(value || '').replace(/"/g, '""');
}

export function normalizeCarrierLabel(carrierRaw: string): string {
  const raw = String(carrierRaw || '').trim();
  if (!raw) return '';
  if (/\bUSPS\b|US[-_\s]POST|UNITED STATES POSTAL/i.test(raw)) return 'USPS';
  if (/\bUPS\b|^UPS[-_]/i.test(raw)) return 'UPS';
  if (/FED[-_\s]?EX/i.test(raw)) return 'FedEx';
  if (/\bDHL\b|^DHL[-_]/i.test(raw)) return 'DHL';
  if (/\bONTRAC\b/i.test(raw)) return 'OnTrac';
  if (/\bLASERSHIP\b/i.test(raw)) return 'LaserShip';
  return '';
}

export function detectCarrierFromUrl(url: string): string {
  const u = String(url || '').toLowerCase();
  if (u.includes('usps.com')) return 'USPS';
  if (u.includes('ups.com')) return 'UPS';
  if (u.includes('fedex.com')) return 'FedEx';
  if (u.includes('dhl.com')) return 'DHL';
  if (u.includes('ontrac.com')) return 'OnTrac';
  return '';
}

export function detectUnambiguousCarrier(trackingNumber: string): string {
  const compact = String(trackingNumber || '').replace(/\s+/g, '');
  if (!compact) return '';
  if (/^1Z[0-9A-Z]{16}$/i.test(compact)) return 'UPS';
  if (/^(?:\d{12}|\d{15}|96\d{18,20})$/.test(compact)) return 'FedEx';
  if (/^(?:(?:94|93|91|420)\d{18,}|[A-Z]{2}\d{9}US)$/i.test(compact)) return 'USPS';
  return '';
}

export function normalizeCarrier(carrierRaw: string, trackingNumber: string): string {
  // Unambiguous tracking number formats take precedence over a mismatched merchant label
  const unambiguous = detectUnambiguousCarrier(trackingNumber);
  if (unambiguous) return unambiguous;

  const fromLabel = normalizeCarrierLabel(carrierRaw);
  if (fromLabel) return fromLabel;

  // Fallback inference for less-specific tracking number formats
  const compact = String(trackingNumber || '').replace(/\s+/g, '');
  if (/^(?:92|95)\d{18,}$/.test(compact)) return 'USPS';
  if (/^\d{12,15}$/.test(compact)) return 'FedEx';
  return carrierRaw || 'Unknown';
}

export function buildCarrierTrackingUrl(carrier: string, trackingNumber: string): string {
  const tn = encodeURIComponent(trackingNumber);
  if (carrier === 'USPS') return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${tn}`;
  if (carrier === 'UPS') return `https://www.ups.com/track?tracknum=${tn}`;
  if (carrier === 'FedEx') return `https://www.fedex.com/fedextrack/?trknbr=${tn}`;
  if (carrier === 'DHL') return `https://www.dhl.com/us-en/home/tracking.html?tracking-id=${tn}`;
  if (carrier === 'OnTrac') return `https://www.ontrac.com/tracking/?number=${tn}`;
  return '';
}
