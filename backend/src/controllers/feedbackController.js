const pool = require('../config/db');
const { sealField } = require('../security/dataFields');
const { transaction, lockActiveAccount } = require('../services/orderSecurityService');

exports.sendFeedback = async (req, res) => {
    await transaction(pool, async connection => {
        await lockActiveAccount(connection, req.user.userId);
        // The ciphertext is bound to the record id, which exists only after the insert.
        const [result] = await connection.execute('INSERT INTO Feedback (UserId, Content) VALUES (?, ?)', [req.user.userId, '']);
        await connection.execute('UPDATE Feedback SET Content = ? WHERE FeedbackId = ?',
            [sealField('Feedback', result.insertId, 'Content', req.body.content), result.insertId]);
    });
    res.status(201).json({ success: true });
};
