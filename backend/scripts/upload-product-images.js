const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const { productBucket, uploadProductImages } = require('../src/services/productImages');

async function main() {
    let store;
    // The configuration message names variables only, never their values.
    try { store = productBucket(); } catch (error) { console.error(error.message); process.exitCode = 1; return; }
    if (!store) {
        console.error('Chưa cấu hình R2: khai báo đủ 4 biến R2_* trong backend/.env rồi chạy lại.');
        process.exitCode = 1;
        return;
    }
    const names = await uploadProductImages({ ...store, onUploaded: name => console.log(`Đã tải lên: products/${name}`) });
    console.log(`Tổng cộng: ${names.length} ảnh.`);
}

main().catch(error => {
    console.error('Tải ảnh lên R2 thất bại:', error.code === 'PRODUCT_IMAGE_TOO_LARGE' ? error.message : error.name);
    process.exitCode = 1;
});
