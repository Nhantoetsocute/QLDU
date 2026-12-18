const { validate } = require('../security/validation');
const { createApiRateLimit } = require('../middleware/apiRateLimit');
const express = require('express');
const router = express.Router();
const voucherController = require('../controllers/voucherController');

const voucherValidateLimit = createApiRateLimit({
    limit: 30,
    windowMs: 15 * 60 * 1000,
    message: 'Bạn kiểm tra mã giảm giá quá nhanh. Vui lòng thử lại sau.',
});

router.get('/', voucherController.getVouchers);
router.post('/validate', voucherValidateLimit, validate('voucher'), voucherController.validateVoucher);  // Validate mã voucher

module.exports = router;
