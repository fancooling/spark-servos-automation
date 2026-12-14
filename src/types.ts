export type CookieJar = Record<string, string>;

export interface OrderSummary {
  orderId: string;
  orderUrl: string;
  gobildaStatus: string;
  orderDate: string;
  summaryHint: string;
}

export interface OrderItem {
  qty: number;
  name: string;
  sku: string;
  price: string;
}

export interface Shipment {
  trackingNumber: string;
  carrier: string;
  trackingUrl: string;
}

export interface OrderDetails {
  items: OrderItem[];
  totalQty: number;
  grandTotal: string;
  shipments: Shipment[];
}

export interface CarrierTrackResult {
  delivered: boolean;
  status: string;
  details: string;
}

export interface ShippingResolution {
  shipments: Shipment[];
  status: string;
  details: string;
  allDelivered: boolean;
}

export interface ExistingRowInfo {
  rowIndex: number;
  overallStatus: string;
  itemsText: string;
}
