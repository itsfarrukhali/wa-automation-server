export const roundMoney = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
export const isMoney = (value, positive = false) => typeof value === "number" && Number.isFinite(value) && value <= 1000000000 && (positive ? value > 0 : value >= 0) && Math.abs(value * 100 - Math.round(value * 100)) < 0.00001;
export const refundedAmount = (booking) => booking.paymentStatus === "refunded"
  ? roundMoney(booking.amountPaid || 0)
  : Math.min(roundMoney(booking.amountPaid || 0), roundMoney((booking.refunds || []).reduce((sum, refund) => sum + refund.amount, 0)));
