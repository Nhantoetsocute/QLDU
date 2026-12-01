-- Chuyển thanh toán online sang SePay (QR chuyển khoản, backend lấy giao dịch qua API). Chạy một lần trên database đã có.
UPDATE PhuongThucThanhToan SET TenPhuongThuc = 'SEPAY' WHERE PaymentMethodId = 2;

-- Giao dịch lấy từ API SePay. TransactionId (id của SePay) chống ghi trùng và là vị trí đồng bộ tiếp theo.
-- OrderId NULL = không khớp mã đơn (khách sửa nội dung): admin đối soát tay.
CREATE TABLE IF NOT EXISTS SepayTransactions (
    TransactionId BIGINT UNSIGNED NOT NULL PRIMARY KEY,
    OrderId BIGINT UNSIGNED NULL,
    Amount BIGINT UNSIGNED NOT NULL,
    Content VARCHAR(255) NOT NULL DEFAULT '',
    ReferenceCode VARCHAR(64) NULL,
    ReceivedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY IDX_SepayTransactions_Order (OrderId),
    CONSTRAINT FK_SepayTransactions_Orders FOREIGN KEY (OrderId) REFERENCES Orders(OrderId) ON DELETE RESTRICT
) ENGINE=InnoDB;
