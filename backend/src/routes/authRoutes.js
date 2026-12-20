const { validate } = require('../security/validation');
const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const verifyToken = require('../middleware/authMiddleware');

const authLimit = require('../middleware/authRateLimit')();
const { createApiRateLimit } = require('../middleware/apiRateLimit');
const { createCaptchaStore, createLoginFailureTracker, requireCaptcha, loginCaptcha } = require('../middleware/captcha');
const passwordChangeLimit = createApiRateLimit({
    limit: 10,
    windowMs: 15 * 60 * 1000,
    keyFn: (req) => `pw-change:${req.user.userId}`,
    message: 'Quá nhiều lần thử đổi mật khẩu. Vui lòng thử lại sau.',
});
router.use((req,res,next) => req.method === 'POST' ? authLimit(req,res,next) : next());

const captchaStore = createCaptchaStore();
const loginFailures = createLoginFailureTracker();
const captchaLimit = createApiRateLimit({ limit: 30, windowMs: 60 * 1000 });
router.get('/captcha', captchaLimit, async (req, res) => {
    res.json(await captchaStore.issue());
});

router.post('/register', validate('register'), requireCaptcha(captchaStore), authController.register);
router.post('/login', validate('login'), loginCaptcha(captchaStore, loginFailures), authController.login);
router.post('/change-password', verifyToken, passwordChangeLimit, validate('changePassword'), authController.changePassword);
router.get('/profile', verifyToken, authController.getProfile);

router.post('/forgot-password', validate('forgot'), requireCaptcha(captchaStore), authController.forgotPassword);
router.post('/verify-otp', validate('otp'), authController.verifyOTP);
router.post('/reset-password', validate('reset'), authController.resetPassword);

module.exports = router;
