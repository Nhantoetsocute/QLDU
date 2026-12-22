const test=require('node:test');
const assert=require('node:assert/strict');

// Real controllers and services against a fake database and a fake SePay API.
const CODE='QLDU0123456789ABCDEF';
let order, payment, transfers, writes;
const execute=async(sql,args)=>{
    if(sql.startsWith('SELECT o.OrderId,o.OrderCode')) return [order.PaymentMethodId===2 && args[1]===7 ? [{...order,State:payment}] : []];
    if(sql.startsWith('SELECT OrderId,UserId,OrderCode')) return [[{...order}]];
    if(sql.startsWith('SELECT OrderId,OrderCode')) return [[{...order}]];
    if(sql.startsWith('SELECT State')) return [[{State:payment}]];
    if(sql.startsWith('SELECT COALESCE')) return [[{Received:transfers.reduce((s,a)=>s+a,0)}]];
    if(sql.includes('DATE_FORMAT')) return [[{Since:'2026-12-22 00:00:00'}]];
    if(sql.startsWith('SELECT MAX(TransactionId)')) return [[{LastId:null}]];
    if(sql.startsWith('INSERT IGNORE INTO SepayTransactions')) { if(args[1]===order.OrderId) transfers.push(args[2]); return [{affectedRows:1}]; } // unmatched money does not count
    if(sql.startsWith('SELECT FoodId,Quantity')) return [[]];
    if(sql.startsWith('UPDATE PaymentTransactions')) payment=/State = '(\w+)'/.exec(sql)[1];
    if(sql.startsWith('UPDATE Orders SET StatusId = 4')) { order.StatusId=4; writes.push('cancel'); }
    return [{affectedRows:1}];
};
const connection={execute,beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{}};
require.cache[require.resolve('../src/config/db')]={id:require.resolve('../src/config/db'),filename:require.resolve('../src/config/db'),loaded:true,
    exports:{execute,getConnection:async()=>connection}};

const sepay=require('../src/services/sepayService');
let bank, fetches;
let configured=true;
sepay.isConfigured=()=>configured;
sepay.fetchTransactions=async()=>{fetches++;return bank();};
const orderController=require('../src/controllers/orderController');
const sepayController=require('../src/controllers/sepayController');

async function cancel(handler,{method=2,arrives=[],bankDown=false,userId=7}={}) {
    order={OrderId:12,UserId:7,OrderCode:CODE,TotalAmount:'50000.00',StatusId:1,PaymentMethodId:method};
    payment='pending';transfers=[];writes=[];fetches=0;
    bank=()=>{ if(bankDown) throw new Error('SEPAY_DOWN'); return arrives.map((amount,i)=>({id:i+1,transferType:'in',transferAmount:amount,content:CODE})); };
    let body, error;
    await handler({user:{userId},params:{id:12}},{json:value=>{body=value;}},e=>{error=e;});
    return {body,error,writes,fetches};
}

for (const [name,handler] of [['order screen',orderController.cancelOrder],['SePay screen',sepayController.cancel]]) {
    test(`${name}: a transfer not yet synced refuses the cancel`,async()=>{
        for(const arrives of [[50000],[1000]]) {
            const result=await cancel(handler,{arrives});
            assert.equal(result.error.status,409);assert.deepEqual(result.writes,[]);assert.equal(result.fetches,1);
        }
    });
    test(`${name}: nothing transferred cancels after one sync; SePay down cancels nothing`,async()=>{
        const ok=await cancel(handler);
        assert.equal(ok.error,undefined);assert.equal(ok.body.orderCode,CODE);assert.deepEqual(ok.writes,['cancel']);assert.equal(ok.fetches,1);
        const down=await cancel(handler,{bankDown:true});
        assert.equal(down.error.status,409);assert.match(down.error.message,/thử hủy lại/);assert.deepEqual(down.writes,[]);
    });
}

test('cancelling a COD order never calls SePay',async()=>{
    const result=await cancel(orderController.cancelOrder,{method:1,bankDown:true});
    assert.equal(result.error,undefined);assert.equal(result.fetches,0);assert.deepEqual(result.writes,['cancel']);
});

test('SePay not configured: a SePay order is not cancelled, a COD order still is',async()=>{
    configured=false;
    const online=await cancel(orderController.cancelOrder);
    assert.equal(online.error.status,409);assert.deepEqual(online.writes,[]);
    const cod=await cancel(orderController.cancelOrder,{method:1});
    assert.equal(cod.error,undefined);assert.deepEqual(cod.writes,['cancel']);
    configured=true;
});

test('another user cannot trigger a sync for this order',async()=>{
    const result=await cancel(sepayController.cancel,{userId:9});
    assert.equal(result.error.status,404);assert.equal(result.fetches,0);assert.deepEqual(result.writes,[]);
});

test('a sync that started before the transfer does not satisfy the cancel',async()=>{
    order={OrderId:12,UserId:7,OrderCode:CODE,TotalAmount:'50000.00',StatusId:1,PaymentMethodId:2};
    payment='pending';transfers=[];writes=[];fetches=0;
    let release;
    bank=()=>fetches===1 ? new Promise(resolve=>{release=resolve;}) : [{id:1,transferType:'in',transferAmount:50000,content:CODE}];
    const earlier=sepayController.syncTransactions({force:true});
    while(!release) await new Promise(setImmediate);
    let error;
    const cancelling=sepayController.cancel({user:{userId:7},params:{id:12}},{json:()=>{}},e=>{error=e;});
    await new Promise(setImmediate);
    release([]);
    await Promise.all([earlier,cancelling]);
    assert.equal(fetches,2);assert.equal(error.status,409);assert.deepEqual(writes,[]);
});

test('back-to-back cancels keep their SePay calls a second apart',async()=>{
    await cancel(sepayController.cancel);
    const started=Date.now();
    await cancel(sepayController.cancel);
    assert.ok(Date.now()-started>=900);
});
