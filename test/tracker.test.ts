import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fetchAllOrderSummaries,
  parseOrderDetailHtml,
  parseOrderListHtml,
} from '../src/gobilda.ts';
import { computeOverallStatus, resolveShippingStatus } from '../src/tracking.ts';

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
});

test('computeOverallStatus uses simple Awaiting -> Shipped -> Delivered progression', () => {
  const notShipped = resolveShippingStatus('Awaiting fulfillment', []);
  assert.equal(computeOverallStatus('Awaiting fulfillment', notShipped), 'Awaiting fulfillment');

  const inTransit = resolveShippingStatus(
    'Completed',
    [{ carrier: 'USPS', trackingNumber: '94001', trackingUrl: '' }],
    () => ({ delivered: false, status: 'In Transit', details: 'On the way' })
  );
  assert.equal(computeOverallStatus('Completed', inTransit), 'Shipped');

  const delivered = resolveShippingStatus(
    'Completed',
    [{ carrier: 'USPS', trackingNumber: '94001', trackingUrl: '' }],
    () => ({ delivered: true, status: 'Delivered', details: 'Left at mailbox' })
  );
  assert.equal(computeOverallStatus('Completed', delivered), 'Delivered');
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
      '104': { rowIndex: 2, overallStatus: 'Delivered', itemsText: '1 × Bolt' },
      '103': { rowIndex: 3, overallStatus: 'Delivered', itemsText: '1 × Nut' },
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
      '104': { rowIndex: 2, overallStatus: 'Delivered', itemsText: '1 × Bolt' },
      '103': { rowIndex: 3, overallStatus: 'Shipped', itemsText: '1 × Nut' },
    },
    false,
    fetcher
  );
  assert.equal(calls.length, 2);
});
