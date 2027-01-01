# Staff Access release checklist
This change adds a separate staff workspace at /staff-access.html. Server
credentials and signing keys must be configured in Vercel, not source. The
staff workspace consumes a tightly restricted API and never renders the
legacy management UI. It supports branch stock, personal StoreHub sales,
and personal clock-in/out with report (Redis-backed).

## Deployment prerequisites
- Set a random POS_SESSION_SECRET (minimum 32 characters) in the target
  environment; keep MASTER_PIN unchanged.
- Configure STAFF_PINS as one entry per credential; a staff-only entry must
  have accessMode:"staff", a unique person id, allowed branches, and the
  verified StoreHub employee ID. If the same person also has a manager PIN,
  use a separate credential; the two entries can refer to the same person id
  but have different access modes. Never store real PINs in Git or test data.
- Migrate any manager/owner/accountant who previously used a device-local
  PIN to a server-managed credential before enabling production: protected
  StoreHub reads now require a signed management session or a private
  integration key (POS_REPORT_KEY, sent as x-pos-report-key). Migrate trusted report clients; the shared support key cannot authorize report data. A legacy offline PIN cannot authenticate to the server.
- Verify the live Redis configuration before enabling any Staff shift writes.
  Use a disposable staff fixture in Preview for actual storage smoke tests;
  never create fake shifts in production.
- Complete the separate legacy management-data migration and device privacy audit before production. The staff workspace does not read legacy device state.

## Verification
- npm test
- npm run pos:build
- npm run test:browser (local HTTP server at 8799)
- npm run ux:audit
- Preview: valid staff PIN, manager PIN, wrong PIN, expiry/logout, branch
  authorization, exact employee matching, redacted stock, no management API.
- Staff schedule, KPI/commission, checkout and existing manager shift report
  integration are not connected to the new workspace yet; do not treat those
  as available.
