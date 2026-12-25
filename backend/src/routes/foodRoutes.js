const { validate, paramId, foodQuery, reviewQuery } = require('../security/validation');
const { createApiRateLimit } = require('../middleware/apiRateLimit');
const express = require('express');
const router = express.Router();
const foodController = require('../controllers/foodController');
const reviewController = require('../controllers/reviewController');
const verifyToken = require('../middleware/authMiddleware');

const reviewLimit = createApiRateLimit({
    limit: 10,
    windowMs: 15 * 60 * 1000,
    // Per account only: customers on the shop's Wi-Fi share one IP, which server.js already limits.
    keyFn: (req) => `review-user:${req.user.userId}`,
    message: 'Bạn gửi đánh giá quá nhanh. Vui lòng thử lại sau ít phút.',
});

router.get('/categories', foodController.getCategories);
router.get('/food', foodQuery, foodController.getFoods);
router.get('/food/:id', paramId, foodController.getFoodById);
router.get('/food/:id/reviews', paramId, reviewQuery, reviewController.getReviews);
router.get('/food/:id/reviews/mine', verifyToken, paramId, reviewController.getMyReview);
router.post('/food/:id/reviews', verifyToken, reviewLimit, paramId, validate('review'), reviewController.saveReview);

module.exports = router;
