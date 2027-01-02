# Staff POS — StoreHub v2 pilot readiness (not live)

The previous no-cash test is closed in the Staff interface, with the original
pending record and duplicate guards retained. Do not replay it or clear its audit.
The live checkout remains disabled. This branch stages an isolated, read-only
preflight and a cash-payload builder; there is deliberately no POST call or new
public API route. It does not change Master, the Staff UI, or payment settings.

## Before any live pilot

1. Owner: in StoreHub BackOffice > Settings > API tokens, create a scoped API
   token (Advanced/Pro). Enable read access for stores, products, inventory,
   employees, payment options and transactions, plus **Transactions: Write**.
   Save it in Vercel as a production-only sensitive variable `STOREHUB_V2_TOKEN`.
   Never paste it into a chat, source file, frontend, or logs. Keep the existing
   legacy StoreHub credentials for the current read-only integration.
2. Verify the approved ordinary retail SKU, staff employee mapping, Pattanakarn
   store ID, available stock, and cash payment method against the new API. Compare
   the v2 and v1 transaction totals for the same branch and date before migrating
   any writes. Successful reads cannot prove write capability.
3. Resolve accounting with the owner. The v2 sale API represents service charge
   as zero. Do not omit the existing 10%, mislabel it as tax, or silently add it
   to product sales. A possible separately approved solution is an existing
   variable-price `Service Charge` SKU with inventory tracking off, and a
   verified tax/accounting configuration. The staged builder refuses a fee
   without this approval or the corresponding SKU. This approach would record
   a separate item, not populate StoreHub's native service-charge field. The
   original POS total, discounts, and fee remain visible in the local receipt.
4. v2 supports Cash, CreditCard, DebitCard and Loyalty as transaction payment
   codes. It does not verify that money was received and does not directly
   represent bank transfer/QR/crypto. Keep other payment methods unavailable
   until the provider and StoreHub reconciliation path are verified. Never
   record a transfer as cash.
5. Wire the approved adapter into the existing server-side pilot guard only
   after steps 1–4. Use a new, authorized, tracked ordinary item, exactly one
   real sale with a genuinely received payment. Use the stable UUID as the
   Idempotency-Key and reconcile the matching reference, invoice, amount,
   employee, product quantities and stock before any expansion. A timeout or
   uncertain response remains pending; do not repeat the charge. Old test is
   retained; if a late upstream posting appears, require owner review.
6. Repeat desktop/mobile QA with preview incapable of writing, then verify one
   real production sale independently in StoreHub. No general rollout before
   pilot confirmation. Preserve staff scope and management-data restrictions.

## Evidence

- `node api/__tests__/staff-checkout-v2.test.mjs` exercises the mocked read-only
  adapter, stable references, field/amount validation, fee approval, ordinary
  item allowlist, and error responses. The fixture reproduces a 120 THB coffee
  discounted by 20% plus 10% fee for 105.60 THB, assuming an explicitly verified
  7% inclusive tax treatment. This is not confirmation of live accounting.
- `npm test` runs existing API/logic/bridge tests. No external sale is generated.

Official contract:
- https://care.storehub.com/en/articles/17610216-how-to-create-a-storehub-api-token
- https://developer.storehub.com/api-docs/v2/transactions/create-transaction/
- https://developer.storehub.com/api-docs/v2/moving-from-v1/
- https://developer.storehub.com/api-docs/v2/products/list-products/
