const pool = require('../config/db');
const { openField } = require('../security/dataFields');
const { transaction, lockActiveAccount } = require('../services/orderSecurityService');

// No admin screen moves orders to "completed", so any order that is not cancelled counts; SePay ones only once paid.
const PURCHASE = `SELECT o.OrderId FROM Orders o JOIN OrderDetails d ON d.OrderId = o.OrderId
    LEFT JOIN PaymentTransactions p ON p.OrderId = o.OrderId
    WHERE o.UserId = ? AND d.FoodId = ? AND o.StatusId <> 4 AND (o.PaymentMethodId <> 2 OR p.State = 'paid') LIMIT 1`;

async function requireFood(db, foodId) {
    const [rows] = await db.execute('SELECT FoodId FROM Food WHERE FoodId = ? AND IsActive = 1', [foodId]);
    if (!rows[0]) throw Object.assign(new Error('Không tìm thấy món'), { status: 404 });
}
async function hasPurchased(db, userId, foodId) {
    const [rows] = await db.execute(PURCHASE, [userId, foodId]);
    return rows.length > 0;
}
// Public list: only the given name (last word in Vietnamese). Sign-up accepts any text as a name, so a word with a
// digit or @ may be a phone number or an email and is not shown.
function authorName(userName) {
    const word = String(userName ?? '').trim().split(/\s+/).pop();
    return !word || /[@\d]/.test(word) ? 'Khách hàng' : word;
}

exports.getReviews = async (req, res) => {
    const foodId = req.params.id;
    const { page, limit } = req.validatedQuery;
    await requireFood(pool, foodId);
    const [[summary]] = await pool.execute('SELECT COUNT(*) AS total, AVG(Rating) AS average FROM Reviews WHERE FoodId = ?', [foodId]);
    // query(), not execute(): some MySQL versions reject numeric LIMIT/OFFSET in prepared statements.
    const [rows] = await pool.query(`SELECT r.ReviewId, r.Rating, r.Comment, DATE_FORMAT(r.CreatedAt, '%d/%m/%Y') AS ReviewDate, u.UserId, u.UserName
        FROM Reviews r JOIN Users u ON u.UserId = r.UserId WHERE r.FoodId = ?
        ORDER BY r.CreatedAt DESC, r.ReviewId DESC LIMIT ? OFFSET ?`, [foodId, limit, (page - 1) * limit]);
    const total = Number(summary.total);
    res.json({
        average: total ? Math.round(Number(summary.average) * 10) / 10 : null,
        total,
        page,
        limit,
        reviews: rows.map(row => ({
            id: row.ReviewId,
            name: authorName(openField('Users', row.UserId, 'UserName', row.UserName)),
            rating: row.Rating,
            comment: row.Comment,
            date: row.ReviewDate,
        })),
    });
};

exports.getMyReview = async (req, res) => {
    const foodId = req.params.id;
    await requireFood(pool, foodId);
    const canReview = await hasPurchased(pool, req.user.userId, foodId);
    const [rows] = await pool.execute('SELECT Rating, Comment FROM Reviews WHERE UserId = ? AND FoodId = ?', [req.user.userId, foodId]);
    res.json({ canReview, review: rows[0] ? { rating: rows[0].Rating, comment: rows[0].Comment } : null });
};

exports.saveReview = async (req, res) => {
    const foodId = req.params.id;
    const { userId } = req.user;
    const { rating, comment } = req.body;
    const saved = await transaction(pool, async connection => {
        // Same owner lock as closeAccount, so no review can appear while the account is being closed.
        await lockActiveAccount(connection, userId);
        await requireFood(connection, foodId);
        if (!await hasPurchased(connection, userId, foodId)) return false;
        await connection.execute(`INSERT INTO Reviews (UserId, FoodId, Rating, Comment) VALUES (?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE Rating = VALUES(Rating), Comment = VALUES(Comment)`, [userId, foodId, rating, comment]);
        return true;
    });
    if (!saved) return res.status(403).json({ error: 'Bạn cần mua món này (đơn chưa hủy, đơn SePay đã thanh toán) trước khi đánh giá.' });
    res.json({ success: true, review: { rating, comment } });
};
