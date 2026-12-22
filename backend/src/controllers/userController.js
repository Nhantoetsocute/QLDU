const { sealField, openField, userLookups } = require('../security/dataFields');
const { publicAsset } = require('../security/output');
const pool = require('../config/db');
const { getAvatarStore } = require('../security/avatarStorage');

// Returns true when the file could not be removed (reported to the client as avatarCleanupPending).
// Only the error code is logged: never a path, key or raw storage error.
async function removeAvatarFile(store, filename) {
    try {
        await store.remove(filename);
        return false;
    } catch (error) {
        console.error('Avatar cleanup failed:', error.code || error.name || 'CLEANUP_FAILED');
        return true;
    }
}
// Old file name taken from the DB, accepted only when it is a file of this very user.
function ownedAvatarName(userId, storedPath) {
    if (!Number.isSafeInteger(Number(userId)) || Number(userId) < 1) return null;
    const match = new RegExp(`^/avatars/(avatar_${Number(userId)}_[a-zA-Z0-9_-]+\\.(?:png|jpe?g|webp))$`).exec(typeof storedPath === 'string' ? storedPath : '');
    return match ? match[1] : null;
}

// Lấy thông tin cá nhân (Profile)
exports.getProfile = async (req, res) => {
    try {
        const [users] = await pool.execute(
            `SELECT 
                UserId, UserCode, 
                UserName as name, 
                Email as email, 
                Phone as phone, 
                Address as address, 
                AvatarUrl as avatar 
            FROM Users 
            WHERE UserId = ?`, 
            [req.user.userId]
        );
        if (users.length === 0) return res.status(404).json({ error: "Không tìm thấy user" });
        
        // Build full URL cho avatar
        const user = users[0];
        for (const [alias,column] of Object.entries({name:'UserName',email:'Email',phone:'Phone',address:'Address'})) user[alias]=openField('Users',req.user.userId,column,user[alias]);
        if (user.avatar) {
            user.avatar = publicAsset(req, user.avatar);
        }
        res.json(user);
    } catch (error) {
        console.error('GetProfile error:', error.code || 'REQUEST_FAILED');
        res.status(500).json({ error: "Lỗi máy chủ" });
    }
};

// Cập nhật thông tin cá nhân
exports.updateProfile = async (req, res) => {
    const { name, phone, address } = req.body;
    
    // Validate: ít nhất 1 trường phải có
    if (name === undefined && phone === undefined && address === undefined) {
        return res.status(400).json({ error: "Cần ít nhất 1 trường để cập nhật" });
    }

    try {
        // Chỉ update các trường được gửi lên (không ghi null thừa)
        const fields = [];
        const values = [];
        
        if (name !== undefined) { fields.push('UserName = ?'); values.push(sealField('Users',req.user.userId,'UserName',name.trim())); }
        if (phone !== undefined) { fields.push('Phone = ?', 'PhoneLookup = ?'); values.push(sealField('Users',req.user.userId,'Phone',phone.trim() || null), userLookups({Phone:phone.trim() || null}).PhoneLookup); }
        if (address !== undefined) { fields.push('Address = ?'); values.push(sealField('Users',req.user.userId,'Address',address.trim() || null)); }
        
        values.push(req.user.userId);

        const [result] = await pool.execute(
            `UPDATE Users SET ${fields.join(', ')} WHERE UserId = ? AND IsActive = 1`,
            values
        );

        if (result.affectedRows !== 1) return res.status(401).json({error:'Tài khoản không còn hoạt động.'});

        // Trả về profile mới sau khi update (để FE đồng bộ ngay)
        const [updated] = await pool.execute(
            `SELECT UserName as name, Email as email, Phone as phone, Address as address, AvatarUrl as avatar 
             FROM Users WHERE UserId = ?`,
            [req.user.userId]
        );

        // Build full URL cho avatar
        const profile = updated[0];
        for (const [alias,column] of Object.entries({name:'UserName',email:'Email',phone:'Phone',address:'Address'})) profile[alias]=openField('Users',req.user.userId,column,profile[alias]);
        if (profile.avatar) {
            profile.avatar = publicAsset(req, profile.avatar);
        }

        res.json({ message: "Cập nhật thành công!", profile });
    } catch (error) {
        console.error('UpdateProfile error:', error.code || 'REQUEST_FAILED');
        if (error.code === 'ER_DUP_ENTRY') {
            return res.status(400).json({ error: "Số điện thoại đã được sử dụng" });
        }
        res.status(500).json({ error: "Lỗi máy chủ" });
    }
};

// Upload ảnh đại diện
function createUploadAvatar({ database = pool, getStore = getAvatarStore } = {}) {
    return async (req, res) => {
        // Set just before COMMIT: from then on the DB may already point at the new file, so it must not be deleted.
        let commitStarted = false;
        try {
            if (!req.file) {
                return res.status(400).json({ error: 'Không tìm thấy file ảnh' });
            }
            const store = getStore();
            const userId = req.user.userId;

            // Đường dẫn tương đối để lưu vào DB
            const avatarPath = `/avatars/${req.file.filename}`;
            const fullUrl = publicAsset(req, avatarPath);

            // Đọc ảnh cũ và cập nhật DB trong một transaction, để hai lần upload song song không bỏ sót file.
            let previousPath;
            let updated;
            let brokenConnection = false;
            const connection = await database.getConnection();
            try {
                await connection.beginTransaction();
                const [rows] = await connection.execute('SELECT AvatarUrl FROM Users WHERE UserId = ? AND IsActive = 1 FOR UPDATE', [userId]);
                previousPath = rows[0]?.AvatarUrl;
                const [result] = await connection.execute(
                    'UPDATE Users SET AvatarUrl = ? WHERE UserId = ? AND IsActive = 1',
                    [avatarPath, userId]
                );
                updated = result.affectedRows === 1;
                commitStarted = true;
                await connection.commit();
            } catch (error) {
                brokenConnection = Boolean(error.fatal);
                await connection.rollback().catch(() => {});
                throw error;
            } finally { if (brokenConnection && connection.destroy) connection.destroy(); else connection.release(); }

            if (!updated) {
                const avatarCleanupPending = await removeAvatarFile(store, req.file.filename);
                return res.status(401).json({error:'Tài khoản không còn hoạt động.',...(avatarCleanupPending?{avatarCleanupPending:true}:{})});
            }
            // DB đã trỏ sang ảnh mới: chỉ lúc này mới xoá ảnh cũ.
            const previousName = ownedAvatarName(userId, previousPath);
            const avatarCleanupPending = previousName && previousName !== req.file.filename
                ? await removeAvatarFile(store, previousName) : false;

            res.json({ message: 'Cập nhật ảnh đại diện thành công!', avatar: fullUrl, ...(avatarCleanupPending?{avatarCleanupPending:true}:{}) });
        } catch (error) {
            let avatarCleanupPending = false;
            if (req.file?.filename && !commitStarted) {
                // Lỗi (DB, hoặc không tạo được store) trước COMMIT: ảnh mới là ảnh mồ côi.
                // Sau khi COMMIT đã bắt đầu thì kết quả có thể là DB đã trỏ sang ảnh mới: thà để lại file mồ côi còn hơn xoá nhầm.
                try { avatarCleanupPending = await removeAvatarFile(getStore(), req.file.filename); }
                catch { console.error('Avatar cleanup failed: STORE_UNAVAILABLE'); avatarCleanupPending = true; }
            }
            console.error('UploadAvatar error:', error.code || 'UPLOAD_ERROR');
            res.status(500).json({ error: 'Lỗi khi upload ảnh đại diện',...(avatarCleanupPending?{avatarCleanupPending:true}:{}) });
        }
    };
}
exports.createUploadAvatar = createUploadAvatar;
exports.uploadAvatar = createUploadAvatar();
