# QuanLyBanNuoc (QLDU)

Ứng dụng quản lý bán nước — React Native (Expo) + Node.js Express + MySQL.

Chatbot tư vấn dùng Google Gemini và chạy trực tiếp trong Expo Go. Xem [hướng dẫn cấu hình, chạy và kiểm thử chatbot](docs/GEMINI_CHATBOT.md).
## Thành viên nhóm

| STT | Họ và tên | MSSV |
|:---:|-----------|------|
| 1 | Nguyễn Văn Kiên | 23810310138 |
| 2 | Đỗ Quang Hà | 23810310132 |
| 3 | Nguyễn Bá Nhân | 23810310144 |
---

## Yêu cầu hệ thống

| Công cụ        | Phiên bản       | Ghi chú                        |
| -------------- | --------------- | ------------------------------ |
| **Node.js**    | 24 LTS            | [nodejs.org](https://nodejs.org); xem `.nvmrc` |
| **MySQL**      | ≥ 8.0           | Có sẵn trong XAMPP             |
| **XAMPP**      | Bất kì          | Bật Apache + MySQL             |
| **Expo CLI**   | Cài qua npx     | Không cần cài global           |
| **Expo Go**    | App trên điện thoại | Tải từ App Store / Google Play |

---

## Hướng dẫn cài đặt (3 bước)

### Bước 1: Tạo Database

1. Mở **XAMPP** → Start **MySQL**
2. Mở **phpMyAdmin** (http://localhost/phpmyadmin)
3. Vào tab **Import** → chọn file `database/QuanLyBanNuoc.sql` → nhấn **Go**
   
   Hoặc dùng CLI:
   ```bash
   cd backend
   npm install
   npm run reset-db
   ```

> File SQL sẽ tự động tạo database `quanlybannuoc`, tất cả bảng, và dữ liệu mẫu (sản phẩm, voucher, bàn...).

### Bước 2: Chạy Backend

```bash
cd backend

# Copy file env mẫu
cp .env.example .env
# (Trên Windows: copy .env.example .env)

# Cài dependencies
npm install

# Chạy server
npm start
```

Backend sẽ chạy tại `http://localhost:3000`. Kiểm tra: http://localhost:3000/api/health

### Bước 3: Chạy Frontend (App Mobile)

```bash
# Ở thư mục gốc project
npm install

npm start
```

Scan QR code bằng app **Expo Go** trên điện thoại (cùng mạng WiFi với máy tính).

Dự án dùng Expo SDK 58. Dùng Expo Go hỗ trợ SDK 58 trên điện thoại.
Chạy `npm start` để hiện QR cho Expo Go qua mạng LAN và xóa cache cũ.
Dự án yêu cầu Node 24.3 trở lên. Lệnh khởi chạy tự chọn Node 24 từ `.nvmrc`,
các đường dẫn cài phổ biến hoặc `QLDU_NODE_BIN`; nếu chưa có runtime phù hợp,
cài Node 24 rồi chạy lại. Có thể kiểm tra bằng `node --version`.

---

## Cấu trúc dự án

```
QLDU/
├── App.js                    # Entry point — Navigation
├── assets/images/            # Ảnh local (banner, sản phẩm)
├── src/
│   ├── config/api.js         # Auto-detect API URL
│   ├── context/              # React Context (User, Cart)
│   ├── navigation/           # Bottom Tab Navigator
│   ├── screens/              # Tất cả màn hình
│   └── theme/                # Dark/Light theme
├── backend/
│   ├── .env.example          # ← Template cấu hình
│   ├── server.js             # Express entry point
│   ├── reset-db.js           # Reset & import database
│   ├── seed_food.js          # Seed sản phẩm
│   ├── public/images/        # Ảnh sản phẩm (serve static)
│   └── src/
│       ├── config/db.js      # MySQL connection pool
│       ├── middleware/        # JWT auth
│       ├── controllers/      # Business logic
│       └── routes/           # API endpoints
└── database/
    └── QuanLyBanNuoc.sql     # Full database schema + seed
```

Ảnh sản phẩm: cấu hình R2 rồi chạy `npm run upload:images` (trong `backend/`) để đẩy `public/images/` lên cloud; `/images/<tên>` đọc từ R2, lỗi hoặc chưa cấu hình thì trả file local.

---

## API Endpoints

| Method | Endpoint                        | Auth | Mô tả                    |
| ------ | ------------------------------- | ---- | ------------------------- |
| POST   | `/api/auth/register`            | ❌   | Đăng ký                  |
| POST   | `/api/auth/login`               | ❌   | Đăng nhập                |
| GET    | `/api/auth/captcha`             | ❌   | Lấy ảnh mã xác nhận      |
| GET    | `/api/user/profile`             | ✅   | Lấy thông tin user       |
| PUT    | `/api/user/profile`             | ✅   | Cập nhật profile         |
| GET    | `/api/food`                     | ❌   | Danh sách sản phẩm       |
| GET    | `/api/categories`               | ❌   | Danh mục                 |
| GET    | `/api/vouchers`                 | ❌   | Danh sách voucher        |
| GET    | `/api/cart`                     | ✅   | Xem giỏ hàng             |
| POST   | `/api/cart`                     | ✅   | Thêm vào giỏ             |
| POST   | `/api/orders`                   | ✅   | Tạo đơn hàng (COD)       |
| GET    | `/api/orders`                   | ✅   | Lịch sử đơn hàng         |
| PUT    | `/api/orders/:id/cancel`        | ✅   | Hủy đơn hàng             |
| POST   | `/api/sepay/create-payment`     | ✅   | Tạo đơn + QR chuyển khoản SePay |
| GET    | `/api/sepay/orders/:id`         | ✅   | Trạng thái / số tiền còn thiếu |
| POST   | `/api/sepay/orders/:id/cancel`  | ✅   | Hủy đơn chưa chuyển khoản |


---

## Biến môi trường (Backend)

Xem file `backend/.env.example` để biết tất cả biến cần thiết.

| Biến              | Mô tả                                  |
| ----------------- | --------------------------------------- |
| `PORT`            | Port server (mặc định: 3000)           |
| `DB_HOST`         | MySQL host (mặc định: 127.0.0.1)      |
| `DB_USER`         | MySQL username (mặc định: root)        |
| `DB_PASSWORD`     | MySQL password (mặc định: rỗng)        |
| `DB_NAME`         | Tên database                            |
| `JWT_SECRET`      | Secret key cho JWT token               |
| `SEPAY_BANK`        | Mã ngân hàng VietQR (MB Bank = `MBBank`) |
| `SEPAY_ACCOUNT_NUMBER` | Số tài khoản nhận tiền (đã liên kết SePay) |
| `SEPAY_ACCOUNT_NAME` | Tên chủ tài khoản, không dấu (tùy chọn) |
| `SEPAY_API_TOKEN`   | API Token SePay — backend tự lấy giao dịch, không cần webhook/public server |
| `SEPAY_PAYMENT_PREFIX` | Từ khóa mã thanh toán (2–5 chữ cái, mặc định `QLDU`) |

---

## Backend công khai và sao lưu

Xem [docs/SECURITY.md](docs/SECURITY.md#chạy-backend-công-khai-và-kiểm-tra): mở backend qua Cloudflare tunnel (`node scripts/run-node.js scripts/public-backend.js`), kiểm tra từ bên ngoài (`node scripts/check-public-security.js <url>`), sao lưu/khôi phục database (`npm run backup`). Giữ khóa mã hóa ở nơi khác thư mục sao lưu.

---

## Scripts Backend

```bash
npm start        # Chạy server
npm run reset-db # Xóa + tạo lại database từ file SQL
npm run seed     # Seed dữ liệu sản phẩm
npm run setup    # reset-db + seed (chạy 1 lần khi mới clone)
```

---
