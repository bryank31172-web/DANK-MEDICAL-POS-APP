// The session contains a credential fingerprint, never the PIN.  Rebuilding
// the account from current server configuration makes revoked PINs and changed
// permissions invalidate existing sessions immediately.
import { createHmac, timingSafeEqual } from "node:crypto";
import { safeEq } from "./_auth.js";
import { staffCheckoutConfigured } from "./_staff-checkout.mjs";

export const SESSION_COOKIE = "__Host-dank-pos-session";
export const SESSION_SECONDS = 8 * 60 * 60;
const MANAGEMENT = new Set(["owner", "manager", "accountant"]);
const BRANCHES = new Set(["Pattanakarn", "Sathorn", "Petchaboon", "Phuket", "Bars"]);
const secret = () => String(process.env.POS_SESSION_SECRET || "");
export const sessionConfigured = () => secret().length >= 32;
const mac = (label, text) => createHmac("sha256", secret()).update(label + "\0" + text).digest("base64url");
const same = (a, b) => {
  const x = Buffer.from(String(a || "")), y = Buffer.from(String(b || ""));
  return x.length > 0 && x.length === y.length && timingSafeEqual(x, y);
};

function account(pin, raw) {
  if (!raw || raw.id === undefined || raw.id === null) return null;
  const role = String(raw.role || "budtender");
  const access = raw.accessMode === "staff" || !MANAGEMENT.has(role) ? "staff" : "management";
  const branches = Array.isArray(raw.branches) ? [...new Set(raw.branches.filter(b => BRANCHES.has(b)))].sort() : [];
  // Separate server-only pilot settings leave all production PIN records untouched.
  const pilot = access==="staff" && String(raw.id)===process.env.STAFF_CHECKOUT_PILOT_STAFF_ID &&
    String(raw.name)===process.env.STAFF_CHECKOUT_PILOT_STAFF_NAME &&
    branches.includes("Pattanakarn") && !!process.env.STAFF_CHECKOUT_PILOT_EMPLOYEE_ID &&
    (!raw.storehubEmployeeId || String(raw.storehubEmployeeId)===process.env.STAFF_CHECKOUT_PILOT_EMPLOYEE_ID);
  return {
    pin: String(pin), id: raw.id, name: String(raw.name || "Staff"),
    role: access === "staff" ? "staff" : role, access, branches,
    storehubEmployeeId: raw.storehubEmployeeId ? String(raw.storehubEmployeeId) : pilot ? process.env.STAFF_CHECKOUT_PILOT_EMPLOYEE_ID : "",
    ...(access==="staff" && raw.viewBranchSales===true ? {viewBranchSales:true} : {}),
    ...(access==="staff" && (raw.canCheckout===true || pilot) ? {canCheckout:true} : {}),
    ...(access==="staff" && raw.viewAdjustedCost===true && typeof raw.staffCostMultiplier==="number" && Number.isFinite(raw.staffCostMultiplier) && raw.staffCostMultiplier>=1 && raw.staffCostMultiplier<=3 ? {viewAdjustedCost:true,staffCostMultiplier:raw.staffCostMultiplier} : {}),
  };
}
function accounts() {
  const out = [];
  if (process.env.MASTER_PIN) out.push(account(process.env.MASTER_PIN, {id:1,name:process.env.MASTER_NAME || "Bryan (CEO)",role:"owner"}));
  try {
    const raw = JSON.parse(process.env.STAFF_PINS || "{}");
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      for (const [pin, cfg] of Object.entries(raw)) {
        const a = account(pin,cfg);
        if (a) out.push(a);
      }
    }
  } catch (e) { console.error("STAFF_PINS is not valid JSON"); }
  return out.filter(Boolean);
}
export function lookupAccount(pin) {
  const matches = accounts().filter(a => safeEq(pin, a.pin));
  // Ambiguous credentials must not silently select a privileged account.
  return matches.length === 1 ? matches[0] : null;
}
export function publicAccount(a) {
  return { id:a.id, name:a.name, role:a.role, accessMode:a.access, branches:a.branches, ...(a.viewBranchSales ? {viewBranchSales:true}:{}), ...(a.viewAdjustedCost ? {viewAdjustedCost:true}:{}), ...(a.canCheckout ? {canCheckout:true,checkoutEnabled:staffCheckoutConfigured(a)}:{}) };
}
function fingerprint(a) { return mac("pos-account-v1", JSON.stringify(a)); }
export function issueSession(a) {
  if (!sessionConfigured()) return null;
  const payload = Buffer.from(JSON.stringify({v:1, f:fingerprint(a), exp:Math.floor(Date.now()/1000)+SESSION_SECONDS})).toString("base64url");
  return payload + "." + mac("pos-session-v1", payload);
}
function tokenFrom(req) {
  const cookie = String(req?.headers?.cookie || "").split(";").map(x=>x.trim()).find(x=>x.startsWith(SESSION_COOKIE+"="));
  return cookie ? cookie.slice(SESSION_COOKIE.length+1) : "";
}
export function readSession(req) {
  if (!sessionConfigured()) return null;
  const token = tokenFrom(req);
  if (!token || token.length > 2048) return null;
  const chunks = token.split(".");
  if (chunks.length !== 2 || !same(chunks[1], mac("pos-session-v1",chunks[0]))) return null;
  try {
    const p = JSON.parse(Buffer.from(chunks[0],"base64url").toString("utf8"));
    if (p.v !== 1 || !Number.isInteger(p.exp) || p.exp <= Math.floor(Date.now()/1000)) return null;
    const matches = accounts().filter(a=>same(p.f,fingerprint(a)));
    return matches.length === 1 ? matches[0] : null;
  } catch (e) { return null; }
}
export function setSessionCookie(res, token) {
  res.setHeader("Set-Cookie", SESSION_COOKIE+"="+(token||"")+"; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age="+(token?SESSION_SECONDS:0));
}
export function requireManagementSession(req,res) {
  const a = readSession(req);
  if (!a || a.access !== "management") {
    res.status(a?403:401).json({error:"Management authentication required"});
    return null;
  }
  return a;
}
export function requireManagementData(req,res) {
  const a=readSession(req);
  if(a && a.access==="management")return true;
  // A Staff session cannot be upgraded by a client-supplied role or the
  // shared customer-support key. Integrations use their own private key.
  if(a) {res.status(403).json({error:"Management authentication required"});return false;}
  const key=process.env.POS_REPORT_KEY;
  if(key && safeEq(req?.headers?.["x-pos-report-key"],key))return true;
  res.status(401).json({error:"Management authentication required"});return false;
}
export function requireStaffSession(req,res) {
  const a = readSession(req);
  if (!a || a.access !== "staff") {
    res.status(a?403:401).json({error:"Staff authentication required"});
    return null;
  }
  return a;
}
