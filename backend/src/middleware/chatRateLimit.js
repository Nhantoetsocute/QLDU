const { ipKey } = require('./ipKey');

const DAY_MS = 24 * 60 * 60 * 1000;

function createChatRateLimit({
  max = 10,
  windowMs = 60000,
  dailyUserMax = 50,
  dailyGlobalMax = 1000,
  dailyWindowMs = DAY_MS,
  maxEntries = 10000,
  now = Date.now,
} = {}) {
  const minuteBuckets = new Map();
  const dailyUserBuckets = new Map();
  let globalDaily = { count: 0, until: 0 };

  const prune = (map, time) => {
    for (const [key, entry] of map) if (entry.until <= time) map.delete(key);
  };
  const getOrCreate = (map, key, time, ttl) => {
    let bucket = map.get(key);
    if (!bucket) {
      while (map.size >= maxEntries) map.delete(map.keys().next().value);
      bucket = { count: 0, until: time + ttl };
      map.set(key, bucket);
    }
    return bucket;
  };
  const reject = (res, until, time, error) => {
    const retryAfter = Math.max(1, Math.ceil((until - time) / 1000));
    res.set('Retry-After', String(retryAfter));
    return res.status(429).json({ success: false, code: 'CHAT_RATE_LIMIT', error, retryAfter });
  };

  return (req, res, next) => {
    const time = now();
    prune(minuteBuckets, time);
    prune(dailyUserBuckets, time);
    if (globalDaily.until <= time) globalDaily = { count: 0, until: time + dailyWindowMs };

    const key = req.user?.userId ? `user:${req.user.userId}` : `ip:${ipKey(req.ip)}`;
    const minuteBucket = getOrCreate(minuteBuckets, key, time, windowMs);
    const dailyBucket = getOrCreate(dailyUserBuckets, key, time, dailyWindowMs);

    if (globalDaily.count >= dailyGlobalMax) {
      return reject(res, globalDaily.until, time, 'Trợ lý AI đã đạt giới hạn sử dụng trong ngày. Vui lòng thử lại sau.');
    }
    if (dailyBucket.count >= dailyUserMax) {
      return reject(res, dailyBucket.until, time, 'Bạn đã đạt giới hạn số câu hỏi trong ngày. Vui lòng thử lại sau.');
    }
    if (minuteBucket.count >= max) {
      return reject(res, minuteBucket.until, time, 'Bạn gửi tin nhắn quá nhanh. Vui lòng đợi một chút rồi thử lại.');
    }

    minuteBucket.count += 1;
    dailyBucket.count += 1;
    globalDaily.count += 1;
    return next();
  };
}

module.exports = { createChatRateLimit };
