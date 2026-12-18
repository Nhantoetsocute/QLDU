const { validate, paramId } = require('../security/validation');
const { createApiRateLimit } = require('../middleware/apiRateLimit');
const express = require('express');
const router = express.Router();
const orderController = require('../controllers/orderController');
const verifyToken = require('../middleware/authMiddleware');

const createOrderLimit = createApiRateLimit({
    limit: 20,
    windowMs: 15 * 60 * 1000,
    keyFn: (req) => [`ip:${req.ip}`, `order-user:${req.user.userId}`],
    message: 'Bạn tạo đơn hàng quá nhanh. Vui lòng thử lại sau ít phút.',
});

router.use(verifyToken);

router.get('/', orderController.getOrderHistory);
router.post('/', createOrderLimit, validate('order'), orderController.createOrder);
router.get('/:id', paramId, orderController.getOrderById);
router.put('/:id/cancel', paramId, orderController.cancelOrder);

module.exports = router;
