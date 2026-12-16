import { CONFIG } from './config.ts';
import { buildCarrierTrackingUrl, normalizeCarrierLabel } from './html.ts';
import type { CarrierTrackResult, Shipment, ShippingResolution } from './types.ts';

export function resolveShippingStatus(
  gobildaStatus: string,
  shipments: Shipment[],
  tracker: (carrier: string, trackingNumber: string) => CarrierTrackResult = lookupCarrierTracking
): ShippingResolution {
  if (shipments.length === 0) {
    const isShipped = /completed|shipped/i.test(gobildaStatus);
    return {
      shipments: [],
      status: isShipped ? 'No Tracking Number' : 'Not Shipped',
      details: isShipped
        ? `Marked ${gobildaStatus} on goBILDA, but no tracking number listed`
        : '',
      allDelivered: false,
    };
  }

  const results: CarrierTrackResult[] = shipments.map((s) => {
    try {
      return tracker(s.carrier, s.trackingNumber);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        delivered: false,
        status: 'Lookup Error',
        details: msg.slice(0, 180),
      };
    }
  });

  const resolvedShipments: Shipment[] = shipments.map((s, idx) => {
    const detected = results[idx]?.detectedCarrier;
    if (detected && detected !== s.carrier) {
      return {
        ...s,
        carrier: detected,
        trackingUrl: buildCarrierTrackingUrl(detected, s.trackingNumber) || s.trackingUrl,
      };
    }
    return s;
  });

  const allDelivered = results.every((r) => r.delivered);
  const statuses = results.map((r) => r.status);
  const detailLines = results.map((r, idx) => {
    const prefix = results.length > 1 ? `[${resolvedShipments[idx].trackingNumber}] ` : '';
    return prefix + (r.details || r.status);
  });

  let aggregateStatus: string;
  if (allDelivered) {
    aggregateStatus = 'Delivered';
  } else if (statuses.some((s) => /out for delivery/i.test(s))) {
    aggregateStatus = 'Out for Delivery';
  } else if (statuses.some((s) => /exception|alert|failure|returned/i.test(s))) {
    aggregateStatus = statuses.find((s) => /exception|alert|failure|returned/i.test(s)) || 'Exception';
  } else if (statuses.some((s) => /in transit/i.test(s))) {
    aggregateStatus = 'In Transit';
  } else {
    aggregateStatus = statuses[0];
  }

  return {
    shipments: resolvedShipments,
    status: aggregateStatus,
    details: detailLines.join('\n'),
    allDelivered,
  };
}

export function computeOrderStatus(gobildaStatus: string, shipping: ShippingResolution): string {
  if (/cancel|refund|declin/i.test(gobildaStatus)) {
    return gobildaStatus;
  }

  // Partially shipped orders are not fully delivered even if an initial parcel arrived
  if (/partial/i.test(gobildaStatus)) {
    return gobildaStatus;
  }

  const gobildaSaysShipped = /\b(completed|shipped)\b/i.test(gobildaStatus);
  if (!gobildaSaysShipped && shipping.shipments.length === 0) {
    return gobildaStatus;
  }

  // Only mark Delivered once goBILDA completed/shipped the full order AND every shipment is delivered
  if (gobildaSaysShipped && shipping.allDelivered) {
    return CONFIG.STATUS_FULLY_COMPLETED;
  }

  return 'Shipped';
}

export function lookupCarrierTracking(carrier: string, trackingNumber: string): CarrierTrackResult {
  const props = PropertiesService.getScriptProperties();

  // 1. Shippo (unified: USPS, UPS, FedEx, DHL)
  const shippoToken = props.getProperty('SHIPPO_API_TOKEN');
  if (shippoToken) {
    return trackViaShippo(shippoToken, carrier, trackingNumber);
  }

  // 2. Ship24 (unified: USPS, UPS, FedEx, DHL)
  const ship24Key = props.getProperty('SHIP24_API_KEY');
  if (ship24Key) {
    return trackViaShip24(ship24Key, trackingNumber);
  }

  // 3. Official USPS Tracking API v3
  if (carrier === 'USPS') {
    const uspsId = props.getProperty('USPS_CLIENT_ID');
    const uspsSecret = props.getProperty('USPS_CLIENT_SECRET');
    if (uspsId && uspsSecret) {
      return trackViaUspsApi(uspsId, uspsSecret, trackingNumber);
    }
  }

  // 4. Official UPS Track API v1
  if (carrier === 'UPS') {
    const upsId = props.getProperty('UPS_CLIENT_ID');
    const upsSecret = props.getProperty('UPS_CLIENT_SECRET');
    if (upsId && upsSecret) {
      return trackViaUpsApi(upsId, upsSecret, trackingNumber);
    }
  }

  return {
    delivered: false,
    status: 'Tracking API Not Configured',
    details: `Add SHIPPO_API_TOKEN, SHIP24_API_KEY, or ${carrier} API keys in Script Properties`,
  };
}

function trackViaShippo(token: string, carrier: string, trackingNumber: string): CarrierTrackResult {
  const carrierToken = carrier.toLowerCase();
  if (!/^(usps|ups|fedex|dhl_express|ontrac|lasership)$/.test(carrierToken)) {
    return {
      delivered: false,
      status: 'Unsupported Carrier',
      details: `Carrier "${carrier}" not mapped for Shippo`,
    };
  }

  const url = `https://api.goshippo.com/tracks/${encodeURIComponent(carrierToken)}/${encodeURIComponent(trackingNumber)}`;
  const resp = UrlFetchApp.fetch(url, {
    method: 'get',
    muteHttpExceptions: true,
    headers: {
      Authorization: `ShippoToken ${token}`,
      Accept: 'application/json',
    },
  });

  if (resp.getResponseCode() !== 200) {
    return {
      delivered: false,
      status: 'Lookup Error',
      details: `Shippo HTTP ${resp.getResponseCode()}: ${resp.getContentText().slice(0, 160)}`,
    };
  }

  const data = JSON.parse(resp.getContentText()) as {
    tracking_status?: {
      status?: string;
      status_details?: string;
      status_date?: string;
      location?: { city?: string; state?: string };
    };
  };
  const ts = data.tracking_status || {};
  const rawStatus = String(ts.status || 'UNKNOWN').toUpperCase();
  const statusMap: Record<string, string> = {
    DELIVERED: 'Delivered',
    TRANSIT: 'In Transit',
    PRE_TRANSIT: 'Pre-Transit',
    FAILURE: 'Exception',
    RETURNED: 'Returned',
    UNKNOWN: 'Unknown',
  };

  let label = statusMap[rawStatus] || rawStatus;
  const detailsText = ts.status_details || '';
  if (rawStatus === 'TRANSIT' && /out for delivery/i.test(detailsText)) {
    label = 'Out for Delivery';
  }

  const loc = ts.location ? [ts.location.city, ts.location.state].filter(Boolean).join(', ') : '';
  const datePart = ts.status_date ? String(ts.status_date).slice(0, 16).replace('T', ' ') : '';
  const summary = [detailsText, loc, datePart].filter(Boolean).join(' | ');

  return {
    delivered: rawStatus === 'DELIVERED',
    status: label,
    details: summary,
  };
}

export interface Ship24TrackingPayload {
  data?: {
    trackings?: Array<{
      tracker?: { courierCode?: string[] };
      shipment?: {
        statusMilestone?: string;
        couriers?: Array<{ courierCode?: string }>;
      };
      events?: Array<{
        status?: string;
        location?: string;
        occurrenceDatetime?: string;
        courierCode?: string;
      }>;
    }>;
  };
}

export function parseShip24Response(data: Ship24TrackingPayload): CarrierTrackResult {
  const tracking = data.data?.trackings?.[0];
  if (!tracking) {
    return { delivered: false, status: 'Unknown', details: 'No tracking data returned by Ship24' };
  }

  const milestone = String(tracking.shipment?.statusMilestone || 'unknown').toLowerCase();
  const latestEvent = tracking.events?.[0] || {};
  const labelMap: Record<string, string> = {
    delivered: 'Delivered',
    out_for_delivery: 'Out for Delivery',
    in_transit: 'In Transit',
    info_received: 'Pre-Transit',
    available_for_pickup: 'Available for Pickup',
    attempt_fail: 'Delivery Attempt Failed',
    exception: 'Exception',
    pending: 'Pending',
  };

  const summary = [
    latestEvent.status || '',
    latestEvent.location || '',
    latestEvent.occurrenceDatetime
      ? String(latestEvent.occurrenceDatetime).slice(0, 16).replace('T', ' ')
      : '',
  ]
    .filter(Boolean)
    .join(' | ');

  const rawCourierCode =
    latestEvent.courierCode ||
    tracking.events?.find((e) => e.courierCode)?.courierCode ||
    tracking.shipment?.couriers?.[0]?.courierCode ||
    tracking.tracker?.courierCode?.[0] ||
    '';
  const detectedCarrier = normalizeCarrierLabel(rawCourierCode) || undefined;

  return {
    delivered: milestone === 'delivered',
    status: labelMap[milestone] || milestone,
    details: summary,
    ...(detectedCarrier ? { detectedCarrier } : {}),
  };
}

function trackViaShip24(apiKey: string, trackingNumber: string): CarrierTrackResult {
  const resp = UrlFetchApp.fetch('https://api.ship24.com/public/v1/trackers/track', {
    method: 'post',
    contentType: 'application/json',
    muteHttpExceptions: true,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json',
    },
    payload: JSON.stringify({ trackingNumber }),
  });

  if (resp.getResponseCode() < 200 || resp.getResponseCode() >= 300) {
    return {
      delivered: false,
      status: 'Lookup Error',
      details: `Ship24 HTTP ${resp.getResponseCode()}: ${resp.getContentText().slice(0, 160)}`,
    };
  }

  const data = JSON.parse(resp.getContentText()) as Ship24TrackingPayload;
  return parseShip24Response(data);
}

function trackViaUspsApi(
  clientId: string,
  clientSecret: string,
  trackingNumber: string
): CarrierTrackResult {
  const token = getUspsAccessToken(clientId, clientSecret);
  const resp = UrlFetchApp.fetch(
    `https://apis.usps.com/tracking/v3r2/tracking/${encodeURIComponent(trackingNumber)}`,
    {
      method: 'get',
      muteHttpExceptions: true,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    }
  );

  if (resp.getResponseCode() !== 200) {
    return {
      delivered: false,
      status: 'Lookup Error',
      details: `USPS HTTP ${resp.getResponseCode()}: ${resp.getContentText().slice(0, 160)}`,
    };
  }

  interface UspsDetail {
    statusCategory?: string;
    statusSummary?: string;
    eventType?: string;
  }
  const data = JSON.parse(resp.getContentText()) as UspsDetail & { trackingDetails?: UspsDetail[] };
  const detail: UspsDetail =
    Array.isArray(data.trackingDetails) && data.trackingDetails.length > 0
      ? data.trackingDetails[0]
      : data;

  const cat = String(detail.statusCategory || '').toUpperCase();
  const statusSummary = detail.statusSummary || detail.eventType || '';
  const isDelivered = cat === 'DELIVERED' || /\bdelivered\b/i.test(statusSummary);

  const labelMap: Record<string, string> = {
    DELIVERED: 'Delivered',
    IN_TRANSIT: 'In Transit',
    PRE_SHIPMENT: 'Pre-Transit',
    PRE_SIT: 'Pre-Transit',
    OUT_FOR_DELIVERY: 'Out for Delivery',
    ALERT: 'Exception',
  };

  let label = labelMap[cat] || (isDelivered ? 'Delivered' : detail.eventType || cat || 'Unknown');
  if (!isDelivered && /out for delivery/i.test(statusSummary)) {
    label = 'Out for Delivery';
  }

  return {
    delivered: isDelivered,
    status: label,
    details: statusSummary,
  };
}

function getUspsAccessToken(clientId: string, clientSecret: string): string {
  const cache = CacheService.getScriptCache();
  const cached = cache.get('USPS_ACCESS_TOKEN');
  if (cached) return cached;

  const resp = UrlFetchApp.fetch('https://apis.usps.com/oauth2/v3/token', {
    method: 'post',
    muteHttpExceptions: true,
    payload: {
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: clientSecret,
    },
  });

  if (resp.getResponseCode() !== 200) {
    throw new Error(`USPS OAuth failed: HTTP ${resp.getResponseCode()} ${resp.getContentText()}`);
  }

  const json = JSON.parse(resp.getContentText()) as { access_token: string; expires_in?: number };
  const ttl = Math.max(60, Math.min(1500, (Number(json.expires_in) || 1800) - 120));
  cache.put('USPS_ACCESS_TOKEN', json.access_token, ttl);
  return json.access_token;
}

function trackViaUpsApi(
  clientId: string,
  clientSecret: string,
  trackingNumber: string
): CarrierTrackResult {
  const token = getUpsAccessToken(clientId, clientSecret);
  const resp = UrlFetchApp.fetch(
    `https://onlinetools.ups.com/api/track/v1/details/${encodeURIComponent(trackingNumber)}`,
    {
      method: 'get',
      muteHttpExceptions: true,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        transId: Utilities.getUuid(),
        transactionSrc: 'gobilda-tracker',
      },
    }
  );

  if (resp.getResponseCode() !== 200) {
    return {
      delivered: false,
      status: 'Lookup Error',
      details: `UPS HTTP ${resp.getResponseCode()}: ${resp.getContentText().slice(0, 160)}`,
    };
  }

  const data = JSON.parse(resp.getContentText()) as {
    trackResponse?: {
      shipment?: Array<{
        package?: Array<{
          currentStatus?: { simplifiedCode?: string; description?: string };
          activity?: Array<{
            date?: string;
            status?: { type?: string; description?: string };
            location?: { address?: { city?: string; stateProvince?: string } };
          }>;
        }>;
      }>;
    };
  };
  const pkg = data.trackResponse?.shipment?.[0]?.package?.[0];
  if (!pkg) {
    return { delivered: false, status: 'Unknown', details: 'No package info returned by UPS' };
  }

  const cur = pkg.currentStatus || {};
  const latest = pkg.activity?.[0] || {};
  const latestStatus = latest.status || {};
  const isDelivered =
    String(cur.simplifiedCode || '').toUpperCase() === 'DELIVERED' ||
    String(latestStatus.type || '').toUpperCase() === 'D' ||
    /\bdelivered\b/i.test(cur.description || '');

  const label = isDelivered
    ? 'Delivered'
    : cur.description || latestStatus.description || 'In Transit';

  const addr = latest.location?.address;
  const loc = addr ? [addr.city, addr.stateProvince].filter(Boolean).join(', ') : '';
  const summary = [cur.description || latestStatus.description, loc, latest.date || '']
    .filter(Boolean)
    .join(' | ');

  return {
    delivered: isDelivered,
    status: label,
    details: summary,
  };
}

function getUpsAccessToken(clientId: string, clientSecret: string): string {
  const cache = CacheService.getScriptCache();
  const cached = cache.get('UPS_ACCESS_TOKEN');
  if (cached) return cached;

  const auth = Utilities.base64Encode(`${clientId}:${clientSecret}`);
  const resp = UrlFetchApp.fetch('https://onlinetools.ups.com/security/v1/oauth/token', {
    method: 'post',
    muteHttpExceptions: true,
    headers: {
      Authorization: `Basic ${auth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    payload: 'grant_type=client_credentials',
  });

  if (resp.getResponseCode() !== 200) {
    throw new Error(`UPS OAuth failed: HTTP ${resp.getResponseCode()} ${resp.getContentText()}`);
  }

  const json = JSON.parse(resp.getContentText()) as { access_token: string; expires_in?: number };
  const ttl = Math.max(60, Math.min(3600, (Number(json.expires_in) || 3600) - 120));
  cache.put('UPS_ACCESS_TOKEN', json.access_token, ttl);
  return json.access_token;
}
