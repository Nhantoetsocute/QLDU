const test=require('node:test');
const assert=require('node:assert/strict');

// The voucher controller runs against a fake pool so these tests never touch the real database.
let poolCalls=[], poolRows=[];
require.cache[require.resolve('../src/config/db')]={id:require.resolve('../src/config/db'),filename:require.resolve('../src/config/db'),loaded:true,
    exports:{execute:async(sql,args)=>{poolCalls.push({sql,args});return [poolRows.map(r=>({...r}))];}}};
const vouchers=require('../src/controllers/voucherController');
const orderSecurity=require('../src/services/orderSecurityService');
const validation=require('../src/security/validation');

const receiver={receiverName:'Nguyễn Văn A',receiverPhone:'0901234567',deliveryAddress:'123 đường A'};
const items=quantities=>quantities.map((quantity,i)=>({productId:i+1,quantity}));
const cod=(quantities,extra)=>validation.schemas.order({...receiver,items:items(quantities),...extra});
const sepay=(quantities,extra)=>validation.schemas.payment({...receiver,cartItems:items(quantities),...extra});

function orderDb({waiting=0,recentLarge=0,voucher,cart=[],price=10000}={}) {
    const calls=[];
    const execute=async(sql,args)=>{
        calls.push({sql,args});
        if(sql.startsWith('SELECT UserId, IsActive')) return [[{UserId:7,IsActive:1}]];
        if(sql.startsWith('SELECT FoodId, Quantity FROM GioHang')) return [cart];
        if(sql.startsWith('SELECT FoodId, BasePrice')) return [[{FoodId:args[0],BasePrice:price,Stock:99,IsActive:1}]];
        if(sql.startsWith('SELECT COUNT(*)')) return [[{n:sql.includes('o.StatusId = 1')?waiting:recentLarge}]];
        if(sql.startsWith('SELECT DiscountAmount')) return [voucher?[{...voucher}]:[]];
        if(sql.startsWith('UPDATE Vouchers SET')) voucher.UsageCount++;
        if(sql.startsWith('UPDATE Vouchers v')) voucher.UsageCount--;
        if(sql.startsWith('SELECT OrderId,OrderCode')) return [[{OrderId:12,OrderCode:'ORDTEST',StatusId:1,PaymentMethodId:1}]];
        if(sql.startsWith('SELECT FoodId,Quantity')) return [[{FoodId:1,Quantity:2}]];
        return [{insertId:12,affectedRows:1}];
    };
    return {execute,calls,
        counts:()=>calls.filter(c=>c.sql.startsWith('SELECT COUNT(*)')),
        wrote:()=>calls.some(c=>/^(INSERT|UPDATE|DELETE)/.test(c.sql))};
}
const rejects=async(db,input,message)=>{
    await assert.rejects(orderSecurity.createOrder(db,7,input),{status:409,message});
    assert.equal(db.wrote(),false);
};
const tenPercent={DiscountAmount:'0.00',DiscountPercentage:'10.00',MinOrderAmount:'0',MaxDiscountAmount:'20000.00',UsageLimit:null,UsageCount:0};

test('COD takes up to 30 units in total; more must be prepaid through SePay',async()=>{
    await orderSecurity.createOrder(orderDb(),7,cod([15,15]));
    await rejects(orderDb(),cod([15,16]),/SePay/);
    await orderSecurity.createOrder(orderDb(),7,sepay([99,99]));
    // DB-cart checkout has the same limit.
    await rejects(orderDb({cart:[{FoodId:1,Quantity:31}]}),validation.schemas.order(receiver),/SePay/);
});

test('a fourth unpaid waiting order is rejected',async()=>{
    for(const input of [cod([1]),sepay([1])]) {
        await orderSecurity.createOrder(orderDb({waiting:2}),7,input);
        const db=orderDb({waiting:3});
        await rejects(db,input,/3 đơn chưa thanh toán/);
        const [{sql,args}]=db.counts();
        for(const part of ['o.StatusId = 1','INTERVAL 24 HOUR','FROM OrderDetails',"NOT EXISTS (SELECT 1 FROM PaymentTransactions","pt.State = 'paid'"]) assert.ok(sql.includes(part),part);
        assert.deepEqual(args,[7]);
    }
});

test('a third unpaid large SePay order in 24 hours is rejected, cancelled ones included',async()=>{
    await orderSecurity.createOrder(orderDb({recentLarge:1}),7,sepay([31]));
    await orderSecurity.createOrder(orderDb({recentLarge:2}),7,sepay([30]));
    const db=orderDb({recentLarge:2});
    await rejects(db,sepay([31]),/2 đơn trên 30 món/);
    const {sql,args}=db.counts()[1];
    for(const part of ['SUM(od.Quantity)','INTERVAL 24 HOUR',"pt.State = 'paid'"]) assert.ok(sql.includes(part),part);
    assert.ok(!sql.includes('StatusId'));
    assert.deepEqual(args,[7,30]);
});

test('reservations are not subject to order limits',async()=>{
    const db=orderDb({waiting:3,recentLarge:2});
    await orderSecurity.createOrder(db,7,validation.schemas.payment({type:'reservation'}));
    assert.equal(db.counts().length,0);
});

test('an exhausted voucher is rejected before anything is written',async()=>{
    const db=orderDb({voucher:{...tenPercent,UsageLimit:5,UsageCount:5}});
    await rejects(db,cod([1],{voucherId:1}),/hết lượt/);
    assert.match(db.calls.find(c=>c.sql.startsWith('SELECT DiscountAmount')).sql,/FOR UPDATE/);
});

test('percentage discounts are capped at MaxDiscountAmount; fixed discounts are not',async()=>{
    const total=async voucher=>(await orderSecurity.createOrder(orderDb({voucher:{...voucher},price:100000}),7,cod([5],{voucherId:1}))).totalAmount;
    assert.equal(await total(tenPercent),480000);
    assert.equal(await total({...tenPercent,MaxDiscountAmount:null}),450000);
    assert.equal(await total({...tenPercent,DiscountAmount:'50000.00'}),450000);
    // The cap is for percentage discounts: a zero cap must not disable a fixed one.
    assert.equal(await total({...tenPercent,DiscountAmount:'50000.00',MaxDiscountAmount:'0.00'}),450000);
});

test('a voucher use is counted on order and given back on cancel',async()=>{
    const voucher={...tenPercent,UsageLimit:1};
    const db=orderDb({voucher});
    await orderSecurity.createOrder(db,7,cod([1],{voucherId:1}));
    assert.equal(voucher.UsageCount,1);
    await orderSecurity.cancelOrder(db,7,12);
    assert.equal(voucher.UsageCount,0);
    const restore=db.calls.find(c=>c.sql.startsWith('UPDATE Vouchers v'));
    assert.match(restore.sql,/o\.VoucherId = v\.VoucherId.*o\.OrderId = \? AND v\.UsageCount > 0/);
    assert.deepEqual(restore.args,[12]);
    assert.ok(db.calls.indexOf(restore)>db.calls.findLastIndex(c=>c.sql.startsWith('UPDATE Food')));
});

test('voucher validation applies the cap, skips exhausted codes and hides internal fields',async()=>{
    const res={status(code){this.code=code;return this;},json(body){this.body=body;}};
    const exhausted=/UsageLimit IS NULL OR UsageCount < UsageLimit/;
    poolCalls=[];
    poolRows=[{id:1,code:'SALE10',discount:'0.00',percentage:'10.00',minOrder:'0.00',maxDiscount:'20000.00'}];
    await vouchers.validateVoucher({body:{code:'SALE10',orderAmount:500000}},res);
    assert.equal(res.body.discountAmount,20000);
    assert.deepEqual(Object.keys(res.body.voucher),['id','code','discount','percentage','minOrder']);
    assert.match(poolCalls[0].sql,exhausted);
    await vouchers.getVouchers({},res);
    assert.match(poolCalls[1].sql,exhausted);
    assert.match(poolCalls[1].sql,/MaxDiscountAmount as maxDiscount/); // the offers screen shows the cap
    poolRows=[];
    await vouchers.validateVoucher({body:{code:'SALE10',orderAmount:500000}},res);
    assert.equal(res.code,404);assert.match(res.body.error,/hết lượt/);
});

test('expiring stale payments commits each order before locking the next and frees each voucher use',async()=>{
    const log=[];
    const execute=async(sql,args)=>{
        if(sql.startsWith('SELECT o.OrderId')) return [[{OrderId:1},{OrderId:2}]];
        if(sql.startsWith('SELECT OrderId,UserId,OrderCode')) return [[{OrderId:args[0],StatusId:1,PaymentMethodId:2}]];
        if(sql.startsWith('SELECT State')) return [[{State:'pending'}]];
        if(sql.startsWith('SELECT COALESCE')) return [[{Received:0}]];
        if(sql.startsWith('SELECT FoodId,Quantity')) return [[]];
        if(sql.startsWith('UPDATE Vouchers v')) log.push('voucher '+args[0]);
        return [{affectedRows:1}];
    };
    const pool={getConnection:async()=>({execute,beginTransaction:async()=>{},commit:async()=>log.push('commit'),rollback:async()=>log.push('rollback'),release:()=>{}})};
    assert.equal(await orderSecurity.expireStalePayments(pool,30),2);
    assert.deepEqual(log,['commit','voucher 1','commit','voucher 2','commit']);
});

test('the order screen cancels an unpaid SePay order but not one that received money',async()=>{
    for(const received of [0,1000]) {
        const writes=[];
        const c={execute:async(sql)=>{
            if(sql.startsWith('SELECT OrderId,OrderCode')) return [[{OrderId:12,OrderCode:'ORDTEST',StatusId:1,PaymentMethodId:2}]];
            if(sql.startsWith('SELECT OrderId,UserId')) return [[{OrderId:12,UserId:7,OrderCode:'ORDTEST',StatusId:1,PaymentMethodId:2}]];
            if(sql.startsWith('SELECT State')) return [[{State:'pending'}]];
            if(sql.startsWith('SELECT COALESCE')) return [[{Received:received}]];
            if(sql.startsWith('SELECT FoodId,Quantity')) return [[]];
            writes.push(sql.split(' ').slice(0,2).join(' '));
            return [{affectedRows:1}];
        }};
        if(received) {
            await assert.rejects(orderSecurity.cancelOrder(c,7,12),{status:409});
            assert.deepEqual(writes,[]);
        } else {
            assert.equal((await orderSecurity.cancelOrder(c,7,12)).orderCode,'ORDTEST');
            assert.deepEqual(writes,['UPDATE PaymentTransactions','UPDATE Orders','UPDATE Vouchers']);
        }
    }
});

test('a misconfigured voucher is refused by validation and checkout alike',async()=>{
    for(const bad of [{DiscountPercentage:'150.00'},{DiscountAmount:'-1.00'},{MaxDiscountAmount:'0.00'}]) {
        const v={...tenPercent,...bad};
        await assert.rejects(orderSecurity.createOrder(orderDb({voucher:v}),7,cod([1],{voucherId:1})),{status:503});
        const res={status(code){this.code=code;return this;},json(body){this.body=body;}};
        poolRows=[{id:1,code:'BAD',discount:v.DiscountAmount,percentage:v.DiscountPercentage,minOrder:'0.00',maxDiscount:v.MaxDiscountAmount}];
        await vouchers.validateVoucher({body:{code:'BAD',orderAmount:500000}},res);
        assert.equal(res.code,503);
    }
});
