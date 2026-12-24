-- Bảng đánh giá sản phẩm và góp ý. Chạy trên database đã có; chỉ thêm bảng nên chạy lại vẫn an toàn.
-- Đánh giá sản phẩm: mỗi tài khoản một đánh giá cho mỗi món. Nội dung hiển thị công khai nên không mã hóa.
CREATE TABLE IF NOT EXISTS Reviews (
    ReviewId BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    UserId BIGINT UNSIGNED NOT NULL,
    FoodId BIGINT UNSIGNED NOT NULL,
    Rating TINYINT UNSIGNED NOT NULL,
    Comment VARCHAR(500) NOT NULL,
    CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY UK_Reviews_User_Food (UserId, FoodId),
    KEY IDX_Reviews_Food_CreatedAt (FoodId, CreatedAt),
    CONSTRAINT CK_Reviews_Rating CHECK (Rating BETWEEN 1 AND 5),
    CONSTRAINT FK_Reviews_Users FOREIGN KEY (UserId) REFERENCES Users(UserId) ON DELETE CASCADE,
    CONSTRAINT FK_Reviews_Food FOREIGN KEY (FoodId) REFERENCES Food(FoodId) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- Góp ý từ Trung tâm trợ giúp. Content được mã hóa (security/dataFields.js) nên cần TEXT.
CREATE TABLE IF NOT EXISTS Feedback (
    FeedbackId BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    UserId BIGINT UNSIGNED NOT NULL,
    Content TEXT NOT NULL,
    CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY IDX_Feedback_UserId (UserId),
    CONSTRAINT FK_Feedback_Users FOREIGN KEY (UserId) REFERENCES Users(UserId) ON DELETE CASCADE
) ENGINE=InnoDB;
