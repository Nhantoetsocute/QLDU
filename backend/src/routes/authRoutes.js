const { validate } = require('../security/validation');
const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const verifyToken = require('../middleware/authMiddleware');

const createAuthRateLimit = require('../middleware/authRateLimit');
const { createApiRateLimit } = require('../middleware/apiRateLimit');
const captcha = require('../middleware/captcha');

// Separate rate-limit buckets per flow so hitting login limits never blocks password recovery (and vice versa),
// and each limiter keys on IP and (email, IP) pair so IP A cannot 429 IP B.
const loginLimit = createAuthRateLimit({ limit: 20, pairLimit: 10, windowMs: 15 * 60 * 1000 });
const registerLimit = createAuthRateLimit({ limit: 10, pairLimit: 5, windowMs: 15 * 60 * 1000 });
const forgotLimit = createAuthRateLimit({ limit: 10, pairLimit: 5, windowMs: 15 * 60 * 1000 });
const otpLimit = createAuthRateLimit({ limit: 15, pairLimit: 10, windowMs: 15 * 60 * 1000 });
const changePasswordIpLimit = createAuthRateLimit({ limit: 15, windowMs: 15 * 60 * 1000 });
const passwordChangeLimit = createApiRateLimit({
    limit: 10,
    windowMs: 15 * 60 * 1000,
    keyFn: (req) => `pw-change:${req.user.userId}`,
    message: 'Quá nhiều lần thử đổi mật khẩu. Vui lòng thử lại sau.',
});
const logoutLimit = createApiRateLimit({ limit: 30, windowMs: 15 * 60 * 1000 });

const captchaStore = process.env.CAPTCHA_PROVIDER === 'turnstile' && process.env.TURNSTILE_SECRET_KEY
    ? captcha.createTurnstileVerifier()
    : captcha.createCaptchaStore();
const loginFailures = captcha.createLoginFailureTracker();
const captchaLimit = createApiRateLimit({ limit: 30, windowMs: 60 * 1000 });
router.get('/captcha', captchaLimit, async (req, res) => {
    res.json(await captchaStore.issue());
});

router.post('/register', registerLimit, validate('register'), captcha.requireCaptcha(captchaStore), authController.register);
router.post('/login', loginLimit, validate('login'), captcha.loginCaptcha(captchaStore, loginFailures), authController.login);
router.post('/logout', logoutLimit, verifyToken, authController.logout);
router.post('/change-password', changePasswordIpLimit, verifyToken, passwordChangeLimit, validate('changePassword'), authController.changePassword);
router.get('/profile', verifyToken, authController.getProfile);

router.post('/forgot-password', forgotLimit, validate('forgot'), captcha.requireCaptcha(captchaStore), authController.forgotPassword);
router.post('/verify-otp', otpLimit, validate('otp'), authController.verifyOTP);
router.post('/reset-password', otpLimit, validate('reset'), authController.resetPassword);

module.exports = router;
