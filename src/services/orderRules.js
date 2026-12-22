export const LARGE_ORDER_UNITS = 30;

export const totalOrderQuantity = (items) => {
  if (!Array.isArray(items)) return 0;
  return items.reduce((sum, item) => sum + Math.max(0, Number(item?.quantity || 0)), 0);
};

export const requiresPrepayment = (totalUnits) => Number(totalUnits || 0) > LARGE_ORDER_UNITS;

export const prepaymentNotice = (totalUnits) =>
  `Đơn trên ${LARGE_ORDER_UNITS} món (hiện có ${Number(totalUnits || 0)} món) cần thanh toán trước qua SePay.`;

export const isSepayPayment = (paymentLabel) => /sepay/i.test(String(paymentLabel || ''));

export const cancelOrderConfirmMessage = (orderId, paymentLabel) => (
  isSepayPayment(paymentLabel)
    ? `Bạn có chắc muốn hủy đơn ${orderId}?\n\nNếu bạn đã chuyển khoản cho đơn này, đừng huỷ.`
    : `Bạn có chắc muốn hủy đơn ${orderId}?`
);
