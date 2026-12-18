const { validate } = require('../security/validation');
const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const verifyToken = require('../middleware/authMiddleware');

const authLimit = require('../middleware/authRateLimit')();
const { createApiRateLimit } = require('../middleware/apiRateLimit');
const passwordChangeLimit = createApiRateLimit({
    limit: 10,
    windowMs: 15 * 60 * 1000,
    keyFn: (req) => `pw-change:${req.user.userId}`,
    message: 'Quá nhiều lần thử đổi mật khẩu. Vui lòng thử lại sau.',
});
router.use((req,res,next) => req.method === 'POST' ? authLimit(req,res,next) : next());

router.post('/register', validate('register'), authController.register);
router.post('/login', validate('login'), authController.login);
router.post('/change-password', verifyToken, passwordChangeLimit, validate('changePassword'), authController.changePassword);
router.get('/profile', verifyToken, authController.getProfile);

router.post('/forgot-password', validate('forgot'), authController.forgotPassword);
router.post('/verify-otp', validate('otp'), authController.verifyOTP);
router.post('/reset-password', validate('reset'), authController.resetPassword);

module.exports = router;
