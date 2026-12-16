import assert from 'node:assert/strict';
import test from 'node:test';
import { HEADERS } from '../src/config.ts';
import {
  fetchAllOrderSummaries,
  parseOrderDetailHtml,
  parseOrderListHtml,
} from '../src/gobilda.ts';
import { buildRowValues } from '../src/sheet.ts';
import {
  computeOrderStatus,
  parseShip24Response,
  resolveShippingStatus,
} from '../src/tracking.ts';

test('parseOrderListHtml extracts order id, status, and placed date', () => {
  const html = `
    <ul class="account-list">
      <li class="account-listItem">
        <div class="account-product-body">
          <div class="account-orderStatus">
            <h6 class="account-orderStatus-label">Awaiting fulfillment</h6>
          </div>
          <h5 class="account-product-title">
            <a href="/account.php?action&#x3D;view_order&amp;order_id&#x3D;100000001">Order #100000001</a>
          </h5>
          <div class="account-product-details">
            <div class="account-product-detail">
              <h6 class="account-product-detail-heading">Order Placed</h6>
              <span>Dec 12th 2026</span>
            </div>
          </div>
        </div>
      </li>
    </ul>`;

  const orders = parseOrderListHtml(html);
  assert.equal(orders.length, 1);
  assert.equal(orders[0].orderId, '100000001');
  assert.equal(orders[0].gobildaStatus, 'Awaiting fulfillment');
  assert.equal(orders[0].orderDate, 'Dec 12th 2026');
});

test('parseOrderDetailHtml extracts items, quantities, SKU, grand total, and USPS tracking', () => {
  const html = `
    Order Contents</h3>
    <ul class="account-list">
      <li class="account-listItem">
        <div class="account-product-body">
          <span class="account-product-price">$5.24</span>
          <h5 class="account-product-title">4 &#215; 1201 Series Quad Block Pattern Mount (27-1)</h5>
          <pre>SKU: 1201-0027-0001</pre>
        </div>
      </li>
    </ul>
    <dl class="account-orderTotal">
      <dt class="account-orderTotal-key">Grand total:</dt>
      <dd class="account-orderTotal-value">$31.41</dd>
    </dl>
    <dt class="definitionList-key">Tracking Link:</dt>
    <dd class="definitionList-value"> 9400100000000000000001 &mdash; USPS </dd>`;

  const details = parseOrderDetailHtml(html);
  assert.equal(details.totalQty, 4);
  assert.equal(details.grandTotal, '$31.41');
  assert.deepEqual(details.items, [
    {
      qty: 4,
      name: '1201 Series Quad Block Pattern Mount (27-1)',
      sku: '1201-0027-0001',
      price: '$5.24',
    },
  ]);
  assert.equal(details.shipments.length, 1);
  assert.equal(details.shipments[0].carrier, 'USPS');
  assert.equal(details.shipments[0].trackingNumber, '9400100000000000000001');
  assert.equal(
    details.shipments[0].trackingUrl,
    'https://tools.usps.com/go/TrackConfirmAction?tLabels=9400100000000000000001'
  );
});

test('parseOrderDetailHtml overrides mismatched carrier label and URL from tracking format', () => {
  const html = `
    <dt class="definitionList-key">Tracking Link:</dt>
    <dd class="definitionList-value">
      <a href="https://tools.usps.com/go/TrackConfirmAction?tLabels=123456789012">123456789012</a> &mdash; USPS
    </dd>
    <dt class="definitionList-key">Tracking Link:</dt>
    <dd class="definitionList-value">
      <a href="https://tools.usps.com/go/TrackConfirmAction?tLabels=1Z999AA10123456784">1Z999AA10123456784</a> &mdash; USPS
    </dd>
    <dt class="definitionList-key">Tracking Link:</dt>
    <dd class="definitionList-value">
      <a href="https://custom.example/track/ABC123">ABC123</a> &mdash; CustomCarrier
    </dd>`;

  const details = parseOrderDetailHtml(html);
  assert.equal(details.shipments.length, 3);

  assert.equal(details.shipments[0].carrier, 'FedEx');
  assert.equal(
    details.shipments[0].trackingUrl,
    'https://www.fedex.com/fedextrack/?trknbr=123456789012'
  );

  assert.equal(details.shipments[1].carrier, 'UPS');
  assert.equal(
    details.shipments[1].trackingUrl,
    'https://www.ups.com/track?tracknum=1Z999AA10123456784'
  );

  assert.equal(details.shipments[2].carrier, 'CustomCarrier');
  assert.equal(details.shipments[2].trackingUrl, 'https://custom.example/track/ABC123');
});

test('parseShip24Response and resolveShippingStatus update carrier and trackingUrl from detected courier', () => {
  const parsedFedEx = parseShip24Response({
    data: {
      trackings: [
        {
          shipment: { statusMilestone: 'in_transit' },
          events: [
            {
              status: 'Arrived At FedEx Facility',
              location: 'MEMPHIS - TN',
              occurrenceDatetime: '2026-12-15T09:51:00Z',
              courierCode: 'fedex',
            },
          ],
        },
      ],
    },
  });
  assert.equal(parsedFedEx.status, 'In Transit');
  assert.equal(parsedFedEx.detectedCarrier, 'FedEx');
  assert.equal(parsedFedEx.details, 'Arrived At FedEx Facility | MEMPHIS - TN | 2026-12-15 09:51');

  const parsedUsps = parseShip24Response({
    data: {
      trackings: [
        {
          shipment: {
            statusMilestone: 'delivered',
            couriers: [{ courierCode: 'us-post' }],
          },
          events: [{ status: 'Delivered', location: 'SEATTLE - WA' }],
        },
      ],
    },
  });
  assert.equal(parsedUsps.delivered, true);
  assert.equal(parsedUsps.detectedCarrier, 'USPS');

  const shipping = resolveShippingStatus(
    'Completed',
    [
      {
        carrier: 'USPS',
        trackingNumber: '9200100000000000000001',
        trackingUrl: 'https://tools.usps.com/go/TrackConfirmAction?tLabels=9200100000000000000001',
      },
    ],
    () => parsedFedEx
  );

  assert.equal(shipping.shipments[0].carrier, 'FedEx');
  assert.equal(
    shipping.shipments[0].trackingUrl,
    'https://www.fedex.com/fedextrack/?trknbr=9200100000000000000001'
  );

  const row = buildRowValues(
    {
      orderId: '100000002',
      orderUrl: 'https://www.gobilda.com/account.php?action=view_order&order_id=100000002',
      gobildaStatus: 'Completed',
      orderDate: 'Dec 14th 2026',
      summaryHint: '',
    },
    { items: [], totalQty: 0, grandTotal: '$10.00', shipments: shipping.shipments },
    shipping,
    'Shipped',
    '2026-12-15 10:00'
  );
  assert.equal(row[6], 'FedEx');
  assert.equal(
    row[7],
    '=HYPERLINK("https://www.fedex.com/fedextrack/?trknbr=9200100000000000000001","9200100000000000000001")'
  );
});

test('computeOrderStatus merges goBILDA and carrier status into Awaiting -> Shipped -> Delivered', () => {
  const notShipped = resolveShippingStatus('Awaiting fulfillment', []);
  assert.equal(computeOrderStatus('Awaiting fulfillment', notShipped), 'Awaiting fulfillment');

  const noTracking = resolveShippingStatus('Completed', []);
  assert.equal(computeOrderStatus('Completed', noTracking), 'Shipped');

  const inTransit = resolveShippingStatus(
    'Completed',
    [{ carrier: 'USPS', trackingNumber: '94001', trackingUrl: '' }],
    () => ({ delivered: false, status: 'In Transit', details: 'On the way' })
  );
  assert.equal(computeOrderStatus('Completed', inTransit), 'Shipped');

  const multiPartialDelivery = resolveShippingStatus(
    'Completed',
    [
      { carrier: 'USPS', trackingNumber: '94001', trackingUrl: '' },
      { carrier: 'FedEx', trackingNumber: '123456789012', trackingUrl: '' },
    ],
    (_carrier, tn) =>
      tn === '94001'
        ? { delivered: true, status: 'Delivered', details: 'Left at porch' }
        : { delivered: false, status: 'In Transit', details: 'In transit' }
  );
  assert.equal(computeOrderStatus('Completed', multiPartialDelivery), 'Shipped');

  const partiallyShippedOrder = resolveShippingStatus(
    'Partially Shipped',
    [{ carrier: 'USPS', trackingNumber: '94001', trackingUrl: '' }],
    () => ({ delivered: true, status: 'Delivered', details: 'Left at mailbox' })
  );
  assert.equal(computeOrderStatus('Partially Shipped', partiallyShippedOrder), 'Partially Shipped');

  const delivered = resolveShippingStatus(
    'Completed',
    [{ carrier: 'USPS', trackingNumber: '94001', trackingUrl: '' }],
    () => ({ delivered: true, status: 'Delivered', details: 'Left at mailbox' })
  );
  assert.equal(computeOrderStatus('Completed', delivered), 'Delivered');

  const cancelled = resolveShippingStatus('Cancelled', []);
  assert.equal(computeOrderStatus('Cancelled', cancelled), 'Cancelled');
});

test('buildRowValues outputs merged 11-column layout without separate goBILDA Status column', () => {
  assert.equal(HEADERS.length, 11);
  assert.equal(HEADERS[2], 'Status');
  assert.equal(HEADERS[3], 'Items & Qty');

  const shipping = resolveShippingStatus(
    'Completed',
    [{ carrier: 'FedEx', trackingNumber: '123456789012', trackingUrl: 'https://example.com/track' }],
    () => ({ delivered: false, status: 'In Transit', details: 'In transit' })
  );
  const status = computeOrderStatus('Completed', shipping);
  const row = buildRowValues(
    {
      orderId: '100000001',
      orderUrl: 'https://www.gobilda.com/account.php?action=view_order&order_id=100000001',
      gobildaStatus: 'Completed',
      orderDate: 'Dec 12th 2026',
      summaryHint: '',
    },
    {
      items: [{ qty: 2, name: 'Servo', sku: '2000-0025-0002', price: '$29.99' }],
      totalQty: 2,
      grandTotal: '$59.98',
      shipments: shipping.shipments,
    },
    shipping,
    status,
    '2026-12-13 20:00'
  );

  assert.equal(row.length, HEADERS.length);
  assert.equal(row[2], 'Shipped');
  assert.equal(row[3], '2 × Servo [2000-0025-0002]');
  assert.equal(row[6], 'FedEx');
  assert.equal(row[8], 'In Transit');
});

test('fetchAllOrderSummaries stops paginating once history is already Delivered', () => {
  const pages: Record<string, string> = {
    'https://www.gobilda.com/account.php?action=order_status': `
      <ul class="account-list">
        <li class="account-listItem"><h6 class="account-orderStatus-label">Awaiting fulfillment</h6><a href="/account.php?action=view_order&order_id=105">Order #105</a></li>
        <li class="account-listItem"><h6 class="account-orderStatus-label">Completed</h6><a href="/account.php?action=view_order&order_id=104">Order #104</a></li>
      </ul>
      <li class="pagination-item pagination-item--next"><a class="pagination-link" href="/account.php?action=order_status&page=2">Next</a></li>`,
    'https://www.gobilda.com/account.php?action=order_status&page=2': `
      <ul class="account-list">
        <li class="account-listItem"><h6 class="account-orderStatus-label">Completed</h6><a href="/account.php?action=view_order&order_id=103">Order #103</a></li>
      </ul>`,
  };

  let calls: string[] = [];
  const fetcher = (_jar: Record<string, string>, url: string): string => {
    calls.push(url);
    return pages[url];
  };

  // Already-delivered history stops at page 1
  calls = [];
  fetchAllOrderSummaries(
    {},
    {
      '104': { rowIndex: 2, status: 'Delivered', itemsText: '1 × Bolt' },
      '103': { rowIndex: 3, status: 'Delivered', itemsText: '1 × Nut' },
    },
    false,
    fetcher
  );
  assert.equal(calls.length, 1);

  // Older open order on page 2 continues to page 2
  calls = [];
  fetchAllOrderSummaries(
    {},
    {
      '104': { rowIndex: 2, status: 'Delivered', itemsText: '1 × Bolt' },
      '103': { rowIndex: 3, status: 'Shipped', itemsText: '1 × Nut' },
    },
    false,
    fetcher
  );
  assert.equal(calls.length, 2);
});
