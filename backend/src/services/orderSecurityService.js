const { sealField } = require('../security/dataFields');
const { randomBytes } = require('node:crypto');
const { quantity, id, fail } = require('../security/validation');
const reject = (message, status = 400) => { const e=new Error(message); e.status=status; throw e; };
// Delivery fee policy; the app shows the same numbers (CheckoutScreen, ProductDetailScreen).
const SHIPPING_FEE=15000, FREE_SHIPPING_FROM=200000;
// Unpaid orders hold stock: cap how many one account can keep, and require prepayment for large ones.
const LARGE_ORDER_UNITS=30, MAX_UNPAID_ORDERS=3, MAX_LARGE_UNPAID_PER_DAY=2;
const NOT_PAID="NOT EXISTS (SELECT 1 FROM PaymentTransactions pt WHERE pt.OrderId = o.OrderId AND pt.State = 'paid')";

// Fixed amount wins over percentage; the cap applies to percentage discounts only.
// NaN means the voucher row is misconfigured: validation and checkout both refuse it.
function voucherDiscount(amount,fixed,percent,cap) {
    const f=Number(fixed), p=Number(percent), c=cap==null || f>0 ? Infinity : Number(cap);
    if (!Number.isFinite(f) || f<0 || !(p>=0 && p<=100) || !(c>0)) return NaN;
    return Math.min(amount, f>0 ? f : Math.min(Math.round(amount*p/100),Math.floor(c)));
}
// Caller holds the Users row lock, so one user's concurrent checkouts cannot both pass these counts.
async function checkOrderLimits(connection,userId,paymentMethodId,lines) {
    const large=lines.reduce((sum,l)=>sum+l.quantity,0)>LARGE_ORDER_UNITS;
    if (large && paymentMethodId===1) reject(`Đơn trên ${LARGE_ORDER_UNITS} món cần thanh toán trước qua SePay.`,409);
    // Reservations have no OrderDetails and hold no stock, so they are not counted.
    const [waiting]=await connection.execute(`SELECT COUNT(*) AS n FROM Orders o WHERE o.UserId = ? AND o.StatusId = 1 AND o.OrderDate > NOW() - INTERVAL 24 HOUR
        AND EXISTS (SELECT 1 FROM OrderDetails od WHERE od.OrderId = o.OrderId) AND ${NOT_PAID}`,[userId]);
    if (Number(waiting[0]?.n ?? 0)>=MAX_UNPAID_ORDERS) reject(`Bạn đang có ${MAX_UNPAID_ORDERS} đơn chưa thanh toán. Vui lòng thanh toán hoặc hủy một đơn đang chờ trước khi đặt thêm.`,409);
    if (!large) return;
    // Any status: cancelling or letting a large order expire must not free a new slot.
    const [recent]=await connection.execute(`SELECT COUNT(*) AS n FROM Orders o WHERE o.UserId = ? AND o.OrderDate > NOW() - INTERVAL 24 HOUR
        AND (SELECT SUM(od.Quantity) FROM OrderDetails od WHERE od.OrderId = o.OrderId) > ? AND ${NOT_PAID}`,[userId,LARGE_ORDER_UNITS]);
    if (Number(recent[0]?.n ?? 0)>=MAX_LARGE_UNPAID_PER_DAY) reject(`Bạn đã tạo ${MAX_LARGE_UNPAID_PER_DAY} đơn trên ${LARGE_ORDER_UNITS} món chưa thanh toán trong 24 giờ qua. Vui lòng thanh toán đơn đang chờ hoặc thử lại sau.`,409);
}

async function lockActiveAccount(connection,userId) {
    const [users] = await connection.execute('SELECT UserId, IsActive FROM Users WHERE UserId = ? FOR UPDATE',[userId]);
    if (!users[0] || Number(users[0].IsActive)!==1) reject('Tài khoản không còn hoạt động.',401);
}
async function createOrder(connection, userId, input) {
    await lockActiveAccount(connection,userId);
    let cart = input.items;
    if (input.type !== 'reservation' && !cart) {
        const [rows] = await connection.execute('SELECT FoodId, Quantity FROM GioHang WHERE UserId = ? ORDER BY FoodId FOR UPDATE',[userId]);
        cart = rows.map(r => ({productId:id(r.FoodId),quantity:quantity(r.Quantity)}));
        if (!cart.length || cart.length > 50) fail('Giỏ hàng trống hoặc quá nhiều món.');
    }
    const lines=[];
    // Same lock order for every checkout prevents duplicate-item and concurrent-stock bypasses.
    for (const item of [...(cart || [])].sort((a,b)=>a.productId-b.productId)) {
        const [rows]=await connection.execute('SELECT FoodId, BasePrice, Stock, IsActive FROM Food WHERE FoodId = ? FOR UPDATE',[item.productId]);
        const food=rows[0];
        if (!food || Number(food.IsActive)!==1 || food.Stock < item.quantity) reject('Sản phẩm ngừng bán hoặc không đủ tồn kho.');
        const price=Number(food.BasePrice);
        if (!Number.isFinite(price) || price < 0 || price > 1e9) reject('Giá sản phẩm không hợp lệ.',503);
        lines.push({productId:item.productId,quantity:item.quantity,price});
    }
    if (input.type !== 'reservation') await checkOrderLimits(connection,userId,input.paymentMethodId,lines);
    // Table deposit is server-owned, matching the existing 100,000 VND policy.
    let totalAmount=input.type === 'reservation' ? 100000 : lines.reduce((sum,l)=>sum+l.price*l.quantity,0);
    // Delivery fee on the goods subtotal (before voucher), same rule the app shows: free from FREE_SHIPPING_FROM.
    const shippingFee=input.type === 'reservation' || totalAmount >= FREE_SHIPPING_FROM ? 0 : SHIPPING_FEE;
    if (input.voucherId) {
        const [rows]=await connection.execute('SELECT DiscountAmount, DiscountPercentage, MinOrderAmount, MaxDiscountAmount, UsageLimit, UsageCount FROM Vouchers WHERE VoucherId = ? AND IsActive = 1 AND ExpiryDate > NOW() FOR UPDATE',[input.voucherId]);
        const v=rows[0];
        if (!v || totalAmount < Number(v.MinOrderAmount)) reject('Voucher không hợp lệ hoặc chưa đạt giá trị đơn tối thiểu.');
        if (v.UsageLimit!=null && Number(v.UsageCount)>=Number(v.UsageLimit)) reject('Mã voucher đã hết lượt sử dụng.',409);
        const discount=voucherDiscount(totalAmount,v.DiscountAmount,v.DiscountPercentage,v.MaxDiscountAmount);
        if (!Number.isFinite(discount)) reject('Cấu hình voucher không hợp lệ.',503);
        totalAmount-=discount;
    }
    totalAmount=Math.round((totalAmount+shippingFee)*100)/100;
    if (!Number.isFinite(totalAmount) || totalAmount<0 || totalAmount>1e9 || (input.paymentMethodId===2 && (totalAmount<=0 || !Number.isInteger(totalAmount)))) reject('Tổng tiền không hợp lệ.');
    const orderCode=input.paymentMethodId===2 ? require('./sepayService').paymentCode()
        : (input.type==='reservation'?'RES':'ORD')+new Date().toISOString().slice(2,10).replace(/-/g,'')+randomBytes(8).toString('hex').toUpperCase();
    const [result]=await connection.execute(`INSERT INTO Orders (OrderCode,UserId,TotalAmount,PaymentMethodId,StatusId,VoucherId,ReceiverName,ReceiverPhone,DeliveryAddress,Note) VALUES (?,?,?,?,1,?,?,?,?,?)`,
        [orderCode,userId,totalAmount,input.paymentMethodId,input.voucherId,'','','',null]);
    const orderId=result.insertId;
    if (input.voucherId) await connection.execute('UPDATE Vouchers SET UsageCount = UsageCount + 1 WHERE VoucherId = ?',[input.voucherId]);
    await connection.execute('UPDATE Orders SET ReceiverName = ?, ReceiverPhone = ?, DeliveryAddress = ?, Note = ? WHERE OrderId = ?',[
        sealField('Orders',orderId,'ReceiverName',input.receiverName),sealField('Orders',orderId,'ReceiverPhone',input.receiverPhone),
        sealField('Orders',orderId,'DeliveryAddress',input.deliveryAddress),sealField('Orders',orderId,'Note',input.note),orderId,
    ]);
    for (const line of lines) {
        await connection.execute('INSERT INTO OrderDetails (OrderId,FoodId,Quantity,UnitPrice,LineTotal) VALUES (?,?,?,?,?)',[orderId,line.productId,line.quantity,line.price,line.quantity*line.price]);
        const [updated]=await connection.execute('UPDATE Food SET Stock = Stock - ? WHERE FoodId = ? AND IsActive = 1 AND Stock >= ?',[line.quantity,line.productId,line.quantity]);
        if (updated.affectedRows!==1) reject('Tồn kho đã thay đổi. Vui lòng thử lại.',409);
    }
    if (input.paymentMethodId===2) await connection.execute("INSERT INTO PaymentTransactions (OrderId, State) VALUES (?, 'pending')",[orderId]);
    if (!input.items && input.type!=='reservation') await connection.execute('DELETE FROM GioHang WHERE UserId = ?',[userId]);
    return {orderId,orderCode,totalAmount};
}
async function restoreStock(connection,orderId) {
    const [details]=await connection.execute('SELECT FoodId,Quantity FROM OrderDetails WHERE OrderId = ? ORDER BY FoodId',[orderId]);
    for (const detail of details) await connection.execute('UPDATE Food SET Stock = Stock + ? WHERE FoodId = ?',[detail.Quantity,detail.FoodId]);
    // Give the voucher use back. After the Food rows, the same lock order as createOrder.
    await connection.execute('UPDATE Vouchers v JOIN Orders o ON o.VoucherId = v.VoucherId SET v.UsageCount = v.UsageCount - 1 WHERE o.OrderId = ? AND v.UsageCount > 0',[orderId]);
}
async function cancelOrder(connection,userId,orderId) {
    const [rows]=await connection.execute('SELECT OrderId,OrderCode,StatusId,PaymentMethodId FROM Orders WHERE OrderId = ? AND UserId = ? FOR UPDATE',[orderId,userId]);
    const order=rows[0];
    if (!order) reject('Không tìm thấy đơn hàng.',404);
    if (Number(order.StatusId)!==1) reject('Chỉ có thể hủy đơn đang chuẩn bị.',409);
    // Unpaid SePay orders must be cancellable here too, or they sit against the waiting-order limit; refused once money has arrived.
    if (Number(order.PaymentMethodId)===2) return cancelSepayOrder(connection,userId,orderId);
    await connection.execute('UPDATE Orders SET StatusId = 4 WHERE OrderId = ? AND UserId = ? AND StatusId = 1',[orderId,userId]);
    await restoreStock(connection,orderId);
    return {orderCode:order.OrderCode};
}
function cents(value) {
    if (!/^\d+(?:\.\d{1,2})?$/.test(String(value))) return null;
    const [whole,fraction='']=String(value).split('.'); return BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'));
}
async function lockGatewayOrder(connection,where,value) {
    const column=where==='code' ? 'OrderCode' : 'OrderId'; // fixed column names only, never user input
    const [orders]=await connection.execute(`SELECT OrderId,UserId,OrderCode,TotalAmount,StatusId,PaymentMethodId FROM Orders WHERE ${column} = ? FOR UPDATE`,[value]);
    const order=orders[0];
    if (!order || Number(order.PaymentMethodId)!==2) return null;
    const [payments]=await connection.execute('SELECT State FROM PaymentTransactions WHERE OrderId = ? FOR UPDATE',[order.OrderId]);
    return payments[0] ? {...order,State:payments[0].State} : null;
}
async function receivedAmount(connection,orderId) {
    const [rows]=await connection.execute('SELECT COALESCE(SUM(Amount),0) AS Received FROM SepayTransactions WHERE OrderId = ?',[orderId]);
    return Number(rows[0]?.Received ?? 0);
}
// Cancel a SePay order nobody has paid anything for (customer cancel or expiry). Partly paid orders stay for admin.
async function cancelPendingPayment(connection,order) {
    if (!order || order.State!=='pending' || Number(order.StatusId)!==1 || await receivedAmount(connection,order.OrderId)>0) return false;
    await connection.execute("UPDATE PaymentTransactions SET State = 'failed' WHERE OrderId = ? AND State = 'pending'",[order.OrderId]);
    const [updated]=await connection.execute('UPDATE Orders SET StatusId = 4 WHERE OrderId = ? AND StatusId = 1',[order.OrderId]);
    if (updated.affectedRows===1) await restoreStock(connection,order.OrderId);
    return true;
}
async function cancelSepayOrder(connection,userId,orderId) {
    const order=await lockGatewayOrder(connection,'id',orderId);
    if (!order || Number(order.UserId)!==Number(userId)) reject('Không tìm thấy đơn hàng.',404);
    if (!await cancelPendingPayment(connection,order)) reject('Đơn đã nhận tiền hoặc không còn chờ thanh toán. Vui lòng liên hệ hỗ trợ.',409);
    return {orderCode:order.OrderCode};
}
// One transaction per order: a batch would hold one order's voucher lock while locking the next order's Food rows,
// which can deadlock with a checkout.
async function expireStalePayments(pool,minutes) {
    const [rows]=await transaction(pool,c=>c.execute(`SELECT o.OrderId FROM Orders o JOIN PaymentTransactions pt ON pt.OrderId = o.OrderId
        WHERE o.PaymentMethodId = 2 AND o.StatusId = 1 AND pt.State = 'pending' AND o.OrderDate < NOW() - INTERVAL ? MINUTE LIMIT 50`,[String(minutes)]));
    let cancelled=0;
    for (const row of rows) if (await transaction(pool,async c=>cancelPendingPayment(c,await lockGatewayOrder(c,'id',row.OrderId)))) cancelled++;
    return cancelled;
}
async function sepayPaymentStatus(connection,userId,orderId) {
    const [rows]=await connection.execute(`SELECT o.OrderId,o.OrderCode,o.TotalAmount,o.StatusId,pt.State FROM Orders o JOIN PaymentTransactions pt ON pt.OrderId = o.OrderId
        WHERE o.OrderId = ? AND o.UserId = ? AND o.PaymentMethodId = 2`,[orderId,userId]);
    if (!rows[0]) reject('Không tìm thấy đơn hàng.',404);
    return {...rows[0],received:await receivedAmount(connection,rows[0].OrderId)};
}
/**
 * One incoming bank transaction pulled from the SePay API (safe to replay: SePay transaction id is the dedup key).
 * Every incoming transfer is recorded; matched ones are summed against the order total.
 * @returns 'paid' | 'overpaid' | 'partial' | 'late' | 'duplicate' | 'unmatched' | 'ignored'
 */
async function handleSepayTransaction(connection,data,findPaymentCode) {
    const id=Number(data?.id), amount=Number(data?.transferAmount);
    if (!Number.isSafeInteger(id) || id<1) return 'ignored';
    if (data?.transferType!=='in' || !Number.isSafeInteger(amount) || amount<=0) {
        // Recorded only to move the sync cursor past it; never matched to an order.
        await connection.execute('INSERT IGNORE INTO SepayTransactions (TransactionId,OrderId,Amount,Content,ReferenceCode) VALUES (?,?,?,?,?)',[id,null,0,'(not incoming)',null]);
        return 'ignored';
    }
    const code=findPaymentCode(data.content) || findPaymentCode(data.code);
    const order=code ? await lockGatewayOrder(connection,'code',code) : null;
    const [inserted]=await connection.execute('INSERT IGNORE INTO SepayTransactions (TransactionId,OrderId,Amount,Content,ReferenceCode) VALUES (?,?,?,?,?)',
        [id,order?.OrderId ?? null,amount,String(data.content ?? '').slice(0,255),String(data.referenceCode ?? '').slice(0,64) || null]);
    if (inserted.affectedRows!==1) return 'duplicate';
    if (!order) return 'unmatched'; // kept in SepayTransactions for manual reconciliation
    if (order.State==='paid') return 'overpaid';
    if (order.State!=='pending' || Number(order.StatusId)!==1) return 'late'; // money after cancel/expiry: admin refunds or restores
    const total=Math.round(Number(order.TotalAmount)), received=await receivedAmount(connection,order.OrderId);
    if (received<total) return 'partial';
    await connection.execute("UPDATE PaymentTransactions SET State = 'paid', TransactionNo = ? WHERE OrderId = ? AND State = 'pending'",
        [`SEPAY:${id}${received>total ? `;OVERPAID:${received-total}` : ''}`,order.OrderId]);
    return received>total ? 'overpaid' : 'paid';
}
// Where to resume pulling from SePay: after the last seen transaction id, or (first run) shortly before the oldest
// pending SePay order. null when no SePay order is waiting, so the API is not called needlessly.
async function sepaySyncCursor(connection) {
    const [pending]=await connection.execute(`SELECT DATE_FORMAT(MIN(o.OrderDate) - INTERVAL 5 MINUTE,'%Y-%m-%d %H:%i:%s') AS Since FROM Orders o
        JOIN PaymentTransactions pt ON pt.OrderId = o.OrderId WHERE o.PaymentMethodId = 2 AND o.StatusId = 1 AND pt.State = 'pending'`);
    if (!pending[0]?.Since) return null;
    const [last]=await connection.execute('SELECT MAX(TransactionId) AS LastId FROM SepayTransactions');
    return last[0]?.LastId ? {sinceId:Number(last[0].LastId)+1} : {dateMin:pending[0].Since};
}
async function transaction(pool,work) {
    let connection;
    try {
        connection=await pool.getConnection(); await connection.beginTransaction();
        const result=await work(connection); await connection.commit(); return result;
    } catch(e) { if(connection) await connection.rollback(); throw e; }
    finally { if(connection) connection.release(); }
}
module.exports={SHIPPING_FEE,FREE_SHIPPING_FROM,voucherDiscount,lockActiveAccount,createOrder,cancelOrder,cancelSepayOrder,expireStalePayments,sepayPaymentStatus,handleSepayTransaction,sepaySyncCursor,transaction,cents};
