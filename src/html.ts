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

export function normalizeCarrier(carrierRaw: string, trackingNumber: string): string {
  const raw = String(carrierRaw || '').toUpperCase();
  if (raw.includes('USPS')) return 'USPS';
  if (raw.includes('UPS')) return 'UPS';
  if (raw.includes('FEDEX')) return 'FedEx';
  if (raw.includes('DHL')) return 'DHL';

  // Fallback inference from tracking number format
  if (/^1Z[0-9A-Z]{16}$/i.test(trackingNumber)) return 'UPS';
  if (/^(94|93|92|91|420)\d{18,}$/.test(trackingNumber)) return 'USPS';
  if (/^\d{12,15}$/.test(trackingNumber)) return 'FedEx';
  return carrierRaw || 'Unknown';
}

export function buildCarrierTrackingUrl(carrier: string, trackingNumber: string): string {
  const tn = encodeURIComponent(trackingNumber);
  if (carrier === 'USPS') return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${tn}`;
  if (carrier === 'UPS') return `https://www.ups.com/track?tracknum=${tn}`;
  if (carrier === 'FedEx') return `https://www.fedex.com/fedextrack/?trknbr=${tn}`;
  if (carrier === 'DHL') return `https://www.dhl.com/us-en/home/tracking.html?tracking-id=${tn}`;
  return '';
}
