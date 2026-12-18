const express = require('express');
const { validate, paramId } = require('../security/validation');
const { createApiRateLimit } = require('../middleware/apiRateLimit');
const sepayController = require('../controllers/sepayController');
const verifyToken = require('../middleware/authMiddleware');
const router = express.Router();

const createPaymentLimit = createApiRateLimit({
    limit: 20,
    windowMs: 15 * 60 * 1000,
    keyFn: (req) => [`ip:${req.ip}`, `sepay-user:${req.user.userId}`],
    message: 'Bạn tạo yêu cầu thanh toán quá nhanh. Vui lòng thử lại sau ít phút.',
});

// Tạo đơn + thông tin QR chuyển khoản — cần đăng nhập
router.post('/create-payment', verifyToken, createPaymentLimit, validate('payment'), sepayController.createPayment);
// Trạng thái thanh toán / số tiền còn thiếu — chủ đơn
router.get('/orders/:id', verifyToken, paramId, sepayController.status);
// Khách hủy khi chưa chuyển khoản — chủ đơn
router.post('/orders/:id/cancel', verifyToken, paramId, sepayController.cancel);

module.exports = router;
