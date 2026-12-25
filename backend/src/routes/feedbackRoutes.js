const { validate } = require('../security/validation');
const { createApiRateLimit } = require('../middleware/apiRateLimit');
const express = require('express');
const router = express.Router();
const feedbackController = require('../controllers/feedbackController');
const verifyToken = require('../middleware/authMiddleware');

const feedbackLimit = createApiRateLimit({
    limit: 5,
    windowMs: 15 * 60 * 1000,
    // Per account only: customers on the shop's Wi-Fi share one IP, which server.js already limits.
    keyFn: (req) => `feedback-user:${req.user.userId}`,
    message: 'Bạn gửi góp ý quá nhanh. Vui lòng thử lại sau ít phút.',
});

router.post('/', verifyToken, feedbackLimit, validate('feedback'), feedbackController.sendFeedback);

module.exports = router;
