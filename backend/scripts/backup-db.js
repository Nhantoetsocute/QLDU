const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const { createBackup, decryptBackup, errorCode } = require('../src/services/backupService');

async function main(args) {
    if (!args.length) {
        console.log(`Đã sao lưu: ${await createBackup()}`);
    } else if (args[0] === '--decrypt' && args.length === 3) {
        decryptBackup(args[1], args[2]);
        console.log(`Đã giải mã: ${path.resolve(args[2])} (dữ liệu chưa mã hóa, hãy xóa sau khi khôi phục).`);
    } else {
        console.error('Cách dùng: npm run backup | node scripts/backup-db.js --decrypt <file.enc> <out.sql>');
        process.exitCode = 2;
    }
}

main(process.argv.slice(2)).catch(error => {
    console.error('Sao lưu thất bại:', errorCode(error));
    process.exitCode = 1;
});
