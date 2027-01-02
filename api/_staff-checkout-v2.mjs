// Staged StoreHub v2 adapter. Intentionally does not submit sales: the business
// owner must confirm the write token, service-charge accounting and real pilot.
// API reference: https://developer.storehub.com/api-docs/v2/transactions/create-transaction/
import { createHash } from 'node:crypto';
import { staffCheckoutProductAllowed } from './_staff-checkout.mjs';

const objectId = /^[0-9a-f]{24}$/i;
const money = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const isMoney = (n) => Number.isFinite(n) && n >= 0 && money(n) === n;
const sum = (rows, key) => money(rows.reduce((total, row) => total + row[key], 0));
const base = 'https://api.storehubhq.com/v2';
const version = '2026-10-12';

// The public v2 endpoint needs a UUID and a distinct invoice number, not a
// custom reference as used by the legacy integration. Keep both stable per
// cashier/request and use the UUID as the future Idempotency-Key.
export function v2Identifiers(staffId, requestId) {
  if (!String(staffId ?? '').trim() || !/^[a-zA-Z0-9_-]{15,80}$/.test(requestId || '')) throw Error('Invalid checkout identity');
  const hash = createHash('sha256').update(JSON.stringify(['dank-staff-checkout-v2',String(staffId), requestId])).digest();
  hash[6] = (hash[6] & 0x0f) | 0x40;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const h = hash.subarray(0,16).toString('hex');
  return { refId: `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`, invoiceNumber: `DCK-ST-V2-${h}` };
}

// v2 data reads only. Never retry writes or treat a successful read as proof
// of transactions:write. Reject truncated lists rather than guessing stock.
async function v2Get(path, token, fetcher) {
  if (typeof token !== 'string' || !token.startsWith('shpat_') || /\s/.test(token)) throw Error('V2 token unavailable');
  const response = await fetcher(base + path,{method:'GET',headers:{Authorization:`Bearer ${token}`,'StoreHub-Version':version,Accept:'application/json'},signal:AbortSignal.timeout(12000),redirect:'error'});
  if (!response.ok) throw Error(`StoreHub v2 read HTTP ${response.status}`);
  const body = await response.json();
  if (!Array.isArray(body?.data) || body.has_more !== false) throw Error('StoreHub v2 incomplete read');
  return body.data;
}

export async function v2Readiness({token,storeId,productId,employeeId,serviceProductId},fetcher=fetch) {
  if (![storeId,productId,employeeId].every(id=>objectId.test(id || ''))) throw Error('Missing StoreHub mapping');
  const [stores,products,employees,options,inventory] = await Promise.all([
    v2Get('/stores',token,fetcher),v2Get('/products',token,fetcher),v2Get('/employees',token,fetcher),
    v2Get('/payment-options',token,fetcher),v2Get(`/stores/${storeId}/inventory`,token,fetcher),
  ]);
  const matches = (rows,id) => rows.filter(r => String(r.id)===id);
  const retail = matches(products,productId);
  const service = serviceProductId && objectId.test(serviceProductId) ? matches(products,serviceProductId) : [];
  return {
    store:matches(stores,storeId).length===1,
    employee:matches(employees,employeeId).length===1,
    retail:retail.length===1 && staffCheckoutProductAllowed(retail[0]) && retail[0].isParentProduct===false && retail[0].trackStockLevel===true,
    stock:inventory.filter(r=>String(r.productId)===productId).length===1 && Number(inventory.find(r=>String(r.productId)===productId)?.quantityOnHand)>=1,
    cash:options.some(p=>p.name==='Cash' && p.isEnabled===true && p.isDeleted===false),
    service:service.length===1 && service[0].id!==productId && service[0].name==='Service Charge' && service[0].trackStockLevel===false && service[0].isParentProduct===false && service[0].priceType==='Variable',
    // A read can't confirm posting capability, service accounting or settlement.
    writeVerified:false,
  };
}

// Prepare the documented v2 *cash* payload, from an already server-priced
// cart. This staging helper has no network write path. Only exact ordinary
// approved product IDs are accepted. The tax rate must be an explicit, verified
// accounting setting, not a default. A fee line requires separate approval.
export function buildV2CashPayload({staffId,requestId,storeId,employeeId,createdAt,pricing,products,taxRate,serviceProductId,serviceAccountingApproved}) {
  if (![storeId,employeeId].every(id=>objectId.test(id||''))) throw Error('Invalid StoreHub mapping');
  if (!Number.isFinite(Date.parse(createdAt))) throw Error('Invalid transaction date');
  if (!Number.isFinite(taxRate) || taxRate<0 || taxRate>1) throw Error('Explicit accounting tax rate required');
  if (!Array.isArray(pricing?.items) || !pricing.items.length || !Array.isArray(products)) throw Error('Invalid cart');
  if (![pricing.grossSubtotal,pricing.subtotal,pricing.discount,pricing.serviceCharge,pricing.total].every(isMoney)) throw Error('Invalid cart totals');
  const seen = new Set();
  // Price inputs in the existing POS already include tax. Split the gross and
  // discounted inclusive amounts without altering the amount paid.
  function line(productId,quantity,original,discounted,unitPrice) {
    if (![original,discounted].every(isMoney) || discounted>original || !Number.isFinite(quantity) || quantity<=0) throw Error('Invalid line amount');
    const subTotal = money(original/(1+taxRate)), net = money(discounted/(1+taxRate));
    const discount = money(subTotal-net),tax = money(discounted-net);
    return {productId,quantity,unitPrice:money(unitPrice/(1+taxRate)),subTotal,discount,tax,total:discounted};
  }
  const rows = pricing.items.map(i=>{
    const candidates=products.filter(p=>p.id===i.id);
    if (!objectId.test(i.id||'') || seen.has(i.id) || candidates.length!==1 || !staffCheckoutProductAllowed(candidates[0]) || candidates[0].isParentProduct!==false || candidates[0].trackStockLevel!==true) throw Error('Product not approved');
    if (![i.listPrice,i.price,i.lineTotal,i.discount].every(isMoney) || !Number.isFinite(i.qty) || i.qty!==1 || i.price>i.listPrice || money(i.price*i.qty)!==i.lineTotal || money(money(i.listPrice*i.qty)-i.lineTotal)!==i.discount) throw Error('Invalid line pricing');
    seen.add(i.id);
    return line(i.id,i.qty,money(i.listPrice*i.qty),i.lineTotal,i.listPrice);
  });
  if (rows.length!==1 || money(pricing.items.reduce((n,i)=>n+money(i.listPrice*i.qty),0))!==pricing.grossSubtotal || sum(rows,'total')!==pricing.subtotal || money(pricing.grossSubtotal-pricing.subtotal)!==pricing.discount || money(pricing.subtotal*0.1)!==pricing.serviceCharge || money(pricing.subtotal+pricing.serviceCharge)!==pricing.total) throw Error('Cart totals do not reconcile');
  if (pricing.serviceCharge>0) {
    if (serviceAccountingApproved!==true || !objectId.test(serviceProductId||'') || seen.has(serviceProductId)) throw Error('Service-charge accounting not approved');
    const service=products.filter(p=>p.id===serviceProductId);
    if (service.length!==1 || service[0].name!=='Service Charge' || service[0].trackStockLevel!==false || service[0].isParentProduct!==false || service[0].priceType!=='Variable') throw Error('Service-charge SKU not verified');
    rows.push(line(serviceProductId,1,pricing.serviceCharge,pricing.serviceCharge,pricing.serviceCharge));
  }
  const subTotal=sum(rows,'subTotal'), discount=sum(rows,'discount'),tax=sum(rows,'tax'),total=sum(rows,'total');
  if (total!==pricing.total || money(subTotal-discount+tax)!==total) throw Error('StoreHub amounts do not reconcile');
  return {...v2Identifiers(staffId,requestId),storeId,employeeId,transactionType:'Sale',transactionTime:createdAt,paymentMethod:'Cash',subTotal,discount,tax,total,items:rows};
}
