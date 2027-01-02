// Shared cashier discount calculation (no employee, product or cost data).
// Prices use integer cents. The server passes the fresh authorized cost;
// the till passes only the adjusted cost already visible to that staff member.
export const money = value => Math.round(value * 100) / 100;
const cents = value => Math.round(value * 100);
const validMoney = value => typeof value === "number" && Number.isFinite(value) &&
  value >= 0 && value <= 1000000 && Math.abs(value * 100 - cents(value)) < 1e-6;
export function adjustedStaffCost(raw, multiplier) {
  if (raw === null || raw === undefined || raw === "" || !Number.isFinite(Number(raw)) ||
      Number(raw) <= 0 || typeof multiplier !== "number" || !Number.isFinite(multiplier) ||
      multiplier < 1 || multiplier > 3) return null;
  const cost = money(Number(raw) * multiplier);
  return cost > 0 ? cost : null;
}
export function discountedPrice(listPrice, floor, discount = {mode:"none"}) {
  if (!validMoney(listPrice) || listPrice <= 0) throw Error("Invalid price / ราคาไม่ถูกต้อง");
  const mode = discount?.mode;
  if (mode === "none") {
    if (validMoney(floor) && floor > 0 && cents(listPrice) < cents(floor)) throw Error("Below staff cost — sale blocked / ราคาต่ำกว่าต้นทุน ไม่สามารถขายได้");
    return listPrice;
  }
  if (!["percent","amount","price"].includes(mode)) throw Error("Invalid discount / ส่วนลดไม่ถูกต้อง");
  const value = discount.value;
  if (!validMoney(value)) throw Error("Enter a valid discount / กรุณากรอกส่วนลดที่ถูกต้อง");
  if (!validMoney(floor) || floor <= 0) throw Error("Cost unavailable — discount blocked / ไม่พบต้นทุน จึงไม่สามารถลดราคา");
  const original = cents(listPrice), minimum = cents(floor);
  if (mode === "percent" && value > 100) throw Error("Percent must be 0–100 / ส่วนลดต้องอยู่ระหว่าง 0–100%");
  let final;
  if (mode === "percent") final = Math.round(original * (10000-cents(value)) / 10000);
  else if (mode === "amount") final = original - cents(value);
  else final = cents(value);
  if (final > original) throw Error("Discount price exceeds original / ราคาหลังลดสูงกว่าราคาเดิม");
  if (final < minimum || final <= 0) throw Error("Below staff cost — discount blocked / ราคาต่ำกว่าต้นทุน ไม่สามารถขายได้");
  return final / 100;
}
