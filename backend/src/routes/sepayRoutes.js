const express = require('express');
const { validate, paramId } = require('../security/validation');
const sepayController = require('../controllers/sepayController');
const verifyToken = require('../middleware/authMiddleware');
const router = express.Router();

// Tạo đơn + thông tin QR chuyển khoản — cần đăng nhập
router.post('/create-payment', verifyToken, validate('payment'), sepayController.createPayment);
// Trạng thái thanh toán / số tiền còn thiếu — chủ đơn
router.get('/orders/:id', verifyToken, paramId, sepayController.status);
// Khách hủy khi chưa chuyển khoản — chủ đơn
router.post('/orders/:id/cancel', verifyToken, paramId, sepayController.cancel);

module.exports = router;
