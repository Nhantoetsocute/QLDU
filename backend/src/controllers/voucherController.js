const pool = require('../config/db');
const { voucherDiscount } = require('../services/orderSecurityService');

// Lấy danh sách voucher còn hiệu lực
exports.getVouchers = async (req, res) => {
    try {
        const [rows] = await pool.execute(`
            SELECT VoucherId as id, Code as code, DiscountAmount as discount,
                   DiscountPercentage as percentage, MinOrderAmount as minOrder, MaxDiscountAmount as maxDiscount,
                   DATE_FORMAT(ExpiryDate, '%d/%m/%Y') as expiryDate
            FROM Vouchers
            WHERE IsActive = 1 AND ExpiryDate > NOW() AND (UsageLimit IS NULL OR UsageCount < UsageLimit)
            ORDER BY ExpiryDate ASC
        `);
        res.json(rows);
    } catch (error) {
        console.error('GetVouchers error:', error.code || 'REQUEST_FAILED');
        res.status(500).json({ error: "Lỗi máy chủ" });
    }
};

// Validate voucher code
exports.validateVoucher = async (req, res) => {
    const { code, orderAmount } = req.body;
    if (!code) {
        return res.status(400).json({ error: "Vui lòng nhập mã voucher" });
    }

    try {
        const [vouchers] = await pool.execute(`
            SELECT VoucherId as id, Code as code, DiscountAmount as discount,
                   DiscountPercentage as percentage, MinOrderAmount as minOrder, MaxDiscountAmount as maxDiscount
            FROM Vouchers
            WHERE Code = ? AND IsActive = 1 AND ExpiryDate > NOW() AND (UsageLimit IS NULL OR UsageCount < UsageLimit)
            LIMIT 1
        `, [code.trim().toUpperCase()]);

        if (vouchers.length === 0) {
            return res.status(404).json({ error: "Mã voucher không hợp lệ, đã hết hạn hoặc đã hết lượt sử dụng" });
        }

        const { maxDiscount, ...voucher } = vouchers[0];
        if (orderAmount < Number(voucher.minOrder)) {
            return res.status(400).json({
                error: `Đơn hàng tối thiểu ${Number(voucher.minOrder).toLocaleString('vi-VN')}đ để dùng mã này`,
                minOrder: voucher.minOrder
            });
        }

        const discountAmount = voucherDiscount(orderAmount, voucher.discount, voucher.percentage, maxDiscount);
        if (!Number.isFinite(discountAmount)) return res.status(503).json({error:"Voucher không hợp lệ"});
        res.json({
            valid: true,
            voucher,
            discountAmount,
            message: `Giảm ${discountAmount.toLocaleString('vi-VN')}đ`
        });
    } catch (error) {
        console.error('ValidateVoucher error:', error.code || 'REQUEST_FAILED');
        res.status(500).json({ error: "Lỗi máy chủ" });
    }
};
